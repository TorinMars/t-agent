// Starts the real T-Agent Browser (apps/browser, Electron) with no window shown and no Dock icon (TAGENT_BROWSER_HEADLESS=1), drives it through
// Playwright's Electron launcher and checks the skeleton of item 1.1: tabs, the address field's navigation, back and forward, the window.open
// policy, the process-model flags and the denied permissions. "Phase plan" 1.1 in docs/design/browser-app.md.
//   - needs a Mac with a login session, and `cd apps/browser && npm install` (it downloads the Electron binary; behind a proxy set
//     ELECTRON_GET_USE_PROXY=1 and GLOBAL_AGENT_HTTPS_PROXY first). Without them the test is skipped with a message.
//   - TA_SKIP_ELECTRON_BROWSER=1 skips it on a Mac too. It is an expensive test of scripts/test-manifest.js and does not run on the Linux CI.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const APP = path.join(__dirname, '..', 'apps', 'browser');
const ELECTRON = path.join(APP, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');

function skipReason() {
  if (process.env.TA_SKIP_ELECTRON_BROWSER === '1') return 'TA_SKIP_ELECTRON_BROWSER=1';
  if (process.platform !== 'darwin') return 'macOS only';
  if (!fs.existsSync(ELECTRON)) return 'Electron is not installed (cd apps/browser && npm install)';
  return '';
}

const PAGES = {
  '/a.html': `<!doctype html><title>Page A</title>
    <a id="blank" target="_blank" href="/b.html">link</a>
    <button id="plain" onclick="window.open('/d.html')">plain</button>
    <button id="popup" onclick="window.open('/c.html', 'p', 'width=320,height=240')">popup</button>
    <button id="bad" onclick="window.open('file:///etc/hosts', 'q', 'width=320,height=240')">bad</button>`,
  '/b.html': '<!doctype html><title>Page B</title><p>b</p>',
  '/c.html': '<!doctype html><title>Popup C</title><p>c</p>',
  '/d.html': '<!doctype html><title>Page D</title><p>d</p>',
};

function startServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const body = PAGES[req.url.split('?')[0]];
      if (!body) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(body);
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

test('T-Agent Browser skeleton: tabs, navigation, window.open policy, process model, denied permissions', { timeout: 120000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-app-'));
  let app;
  try {
    app = await _electron.launch({
      executablePath: ELECTRON,
      args: [APP],
      env: { ...process.env, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_START_URL: `${base}/a.html` },
      timeout: 60000,
    });
    const ui = await app.firstWindow();
    const list = () => ui.evaluate(() => window.tagentBrowser.tabs.list());
    const titles = async () => (await list()).tabs.map(tab => tab.title);
    // Runs in the main process: the web contents of the tabs (not the UI window's own page), found by their URL.
    const tabContents = url => app.evaluate(({ webContents }, wanted) => {
      const found = webContents.getAllWebContents().find(c => c.getURL() === wanted);
      return found ? found.id : null;
    }, url);
    const inContents = (url, code) => app.evaluate(async ({ webContents }, [wanted, source]) => {
      const found = webContents.getAllWebContents().find(c => c.getURL() === wanted);
      return found ? found.executeJavaScript(source, true) : '__no_contents__';
    }, [url, code]);
    const windowCount = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

    await t.test('the first tab opens the start page and the UI hears its title', async () => {
      const state = await until(list, s => s.tabs.length === 1 && s.tabs[0].title === 'Page A', 'the first tab to load Page A');
      assert.equal(state.activeId, state.tabs[0].id);
      assert.equal(state.tabs[0].url, `${base}/a.html`);
      assert.equal(await windowCount(), 1);
    });

    await t.test('the UI window exposes only window.tagentBrowser.tabs, with no Node', async () => {
      assert.deepEqual(await ui.evaluate(() => Object.keys(window.tagentBrowser)), ['tabs']);
      assert.deepEqual(await ui.evaluate(() => Object.keys(window.tagentBrowser.tabs).sort()),
        ['activate', 'back', 'close', 'create', 'forward', 'list', 'navigate', 'on', 'reload']);
      assert.equal(await ui.evaluate(() => [typeof require, typeof process, typeof module, typeof ipcRenderer].join(',')), 'undefined,undefined,undefined,undefined');
    });

    await t.test('a page has no Node and no bridge, and its tab is sandboxed and isolated', async () => {
      const page = await inContents(`${base}/a.html`, '[typeof require, typeof process, typeof tagentBrowser, typeof ipcRenderer].join(",")');
      assert.equal(page, 'undefined,undefined,undefined,undefined');
      const prefs = await app.evaluate(({ webContents }, wanted) => {
        const found = webContents.getAllWebContents().find(c => c.getURL() === wanted);
        const { sandbox, contextIsolation, nodeIntegration, nodeIntegrationInSubFrames, webviewTag } = found.getLastWebPreferences();
        return { sandbox, contextIsolation, nodeIntegration, nodeIntegrationInSubFrames, webviewTag };
      }, `${base}/a.html`);
      assert.deepEqual(prefs, { sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false });
    });

    await t.test('create, navigate with a typed host, switch, back and forward', async () => {
      const second = await ui.evaluate(url => window.tagentBrowser.tabs.create(url), `${base}/b.html`);
      await until(list, s => s.tabs.length === 2 && s.tabs[1].title === 'Page B' && s.activeId === second.id, 'the second tab to load Page B');
      // A host with a port, typed without a scheme, is http (a local address) and loads.
      const typed = await ui.evaluate(([id, text]) => window.tagentBrowser.tabs.navigate(id, text), [second.id, `127.0.0.1:${new URL(base).port}/d.html`]);
      assert.equal(typed, `${base}/d.html`);
      const loaded = await until(list, s => s.tabs[1].title === 'Page D' && s.tabs[1].canGoBack, 'the typed address to load Page D');
      assert.equal(loaded.tabs[1].url, `${base}/d.html`);
      // Text that a tab must not load is refused by the main process, not loaded.
      assert.equal(await ui.evaluate(id => window.tagentBrowser.tabs.navigate(id, 'javascript:alert(1)'), second.id), null);
      assert.equal(await ui.evaluate(id => window.tagentBrowser.tabs.navigate(id, 'file:///etc/hosts'), second.id), null);
      await ui.evaluate(id => window.tagentBrowser.tabs.back(id), second.id);
      await until(list, s => s.tabs[1].title === 'Page B' && s.tabs[1].canGoForward, 'Back to Page B');
      await ui.evaluate(id => window.tagentBrowser.tabs.forward(id), second.id);
      await until(list, s => s.tabs[1].title === 'Page D', 'Forward to Page D');
      await ui.evaluate(id => window.tagentBrowser.tabs.reload(id), second.id);
      await until(list, s => s.tabs[1].title === 'Page D' && !s.tabs[1].loading, 'the reload to finish');
      const first = (await list()).tabs[0];
      assert.equal(await ui.evaluate(id => window.tagentBrowser.tabs.activate(id), first.id), true);
      assert.equal((await list()).activeId, first.id);
      // Only the active tab is visible.
      const visible = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.map(view => view.getVisible()));
      assert.equal(visible.filter(Boolean).length, 1, 'one visible tab view');
    });

    await t.test('tab views fill the area below the UI strip and follow a resize', async () => {
      const bounds = () => app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        return { content: win.contentView.getBounds(), views: win.contentView.children.map(view => view.getBounds()) };
      });
      const before = await bounds();
      for (const view of before.views) {
        assert.deepEqual(view, { x: 0, y: 80, width: before.content.width, height: before.content.height - 80 });
      }
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(900, 600));
      const after = await until(bounds, b => b.content.width === 900 && b.views.every(view => view.width === 900), 'the tab views to follow the resize');
      for (const view of after.views) assert.deepEqual(view, { x: 0, y: 80, width: 900, height: 520 });
    });

    await t.test('window.open: a target=_blank link and a call without features open tabs, a call with features a popup, a bad scheme nothing', async () => {
      const startTabs = (await list()).tabs.length;
      const first = (await list()).tabs[0];
      await inContents(`${base}/a.html`, "document.getElementById('blank').click()");
      await until(list, s => s.tabs.length === startTabs + 1, 'the link to open a tab');
      let state = await list();
      assert.equal(state.tabs[1].url, `${base}/b.html`, 'the new tab sits next to the one that opened it');
      assert.equal(state.activeId, state.tabs[1].id);
      assert.equal(await windowCount(), 1, 'no window for a plain link');

      await ui.evaluate(id => window.tagentBrowser.tabs.activate(id), first.id);
      await inContents(`${base}/a.html`, "document.getElementById('plain').click()");
      await until(list, s => s.tabs.length === startTabs + 2, 'window.open(url) to open a tab');
      assert.equal(await windowCount(), 1, 'no window for window.open without features');

      await inContents(`${base}/a.html`, "document.getElementById('bad').click()");
      await new Promise(resolve => setTimeout(resolve, 500));
      assert.equal(await windowCount(), 1, 'a file: URL opens nothing');
      assert.equal((await list()).tabs.length, startTabs + 2);

      await inContents(`${base}/a.html`, "document.getElementById('popup').click()");
      await until(windowCount, n => n === 2, 'window.open with features to make a window');
      assert.equal((await list()).tabs.length, startTabs + 2, 'a popup is not a tab');
      const popupTitle = await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => w.getTitle())), t => t.includes('Popup C'), 'the popup to load');
      assert.ok(popupTitle.includes('Popup C'));
      await app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) if (w.getTitle() === 'Popup C') w.close(); });
      await until(windowCount, n => n === 1, 'the popup to close');
    });

    await t.test('permission requests of a page are denied', async () => {
      const answer = await inContents(`${base}/a.html`, `new Promise(resolve => navigator.geolocation.getCurrentPosition(
        () => resolve('granted'), error => resolve('denied:' + error.code)))`);
      assert.equal(answer, 'denied:1');
      assert.equal(await inContents(`${base}/a.html`, 'Notification.requestPermission()'), 'denied');
    });

    await t.test('the profile is kept in the folder of the app', async () => {
      const profile = path.join(userData, 'Default');
      await until(async () => fs.existsSync(profile), Boolean, 'the profile folder');
      assert.ok(fs.statSync(profile).isDirectory());
    });

    await t.test('closing tabs: the window closes with its last tab', async () => {
      let state = await list();
      for (const tab of state.tabs.slice(1)) assert.equal(await ui.evaluate(id => window.tagentBrowser.tabs.close(id), tab.id), true);
      state = await until(list, s => s.tabs.length === 1, 'one tab to be left');
      assert.equal(state.activeId, state.tabs[0].id);
      // The window goes away while the call is still answering, so the call itself is not awaited.
      ui.evaluate(id => window.tagentBrowser.tabs.close(id), state.tabs[0].id).catch(() => {});
      await until(windowCount, n => n === 0, 'the window to close with its last tab');
    });
  } finally {
    if (app) await app.close().catch(() => {});
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
