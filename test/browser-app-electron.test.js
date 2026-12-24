// Starts the real T-Agent Browser (apps/browser, Electron) with no window shown and no Dock icon (TAGENT_BROWSER_HEADLESS=1), drives it through
// Playwright's Electron launcher and checks the skeleton of item 1.1: tabs, the address field's navigation, back and forward, the window.open
// policy, the process-model flags and the denied permissions; and the tab and window model of item 1.2: reordering, a tab out to a new window and
// between windows, the closed-tab stack, and the session that comes back after a crash and after a quit; item 1.3: the menu bar, zoom and find; and
// item E.1: Chrome extension support (off by default; with it on, a small test extension from test/fixtures/browser-extensions/ runs in the real app).
// "Phase plan" in docs/design/browser-app.md.
//   - needs a Mac with a login session, and `cd apps/browser && npm install` (it downloads the Electron binary; behind a proxy set
//     ELECTRON_GET_USE_PROXY=1 and GLOBAL_AGENT_HTTPS_PROXY first). Without them the test is skipped with a message.
//   - TA_SKIP_ELECTRON_BROWSER=1 skips it on a Mac too. It is an expensive test of scripts/test-manifest.js and does not run on the Linux CI.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { uiWindow, isClosingWindowError, systemClipboard } = require('./helpers/browser-app');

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
  '/f.html': '<!doctype html><title>Find page</title><p>one needle, two needle, three needle, and hay.</p><input id="field" value="some text">',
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
    const ui = await uiWindow(app);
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

    await t.test('the UI subscribes to its events without a listener warning, after a reload and after tabs and windows came and went', async () => {
      const warnings = [];
      const onConsole = message => { if (/MaxListenersExceededWarning/.test(message.text())) warnings.push(message.text()); };
      ui.on('console', onConsole);
      await ui.reload();
      await ui.waitForSelector('.tab');
      for (let round = 0; round < 3; round += 1) {
        await ui.evaluate(async () => { const tab = await window.tagentBrowser.tabs.create(''); await window.tagentBrowser.tabs.close(tab.id); });
      }
      await until(list, s => s.tabs.length === 1, 'the extra tabs to close');
      // The warning is printed on the next tick of the preload: give it time to arrive.
      await new Promise(resolve => setTimeout(resolve, 500));
      ui.off('console', onConsole);
      assert.deepEqual(warnings, []);
    });

    await t.test('the UI window exposes only its own groups of window.tagentBrowser, with no Node', async () => {
      assert.deepEqual((await ui.evaluate(() => Object.keys(window.tagentBrowser))).sort(), ['bookmarks', 'chrome', 'data', 'downloads', 'extensions', 'gate', 'history', 'importChrome', 'menus', 'page', 'tabs']);
      assert.deepEqual(await ui.evaluate(() => Object.keys(window.tagentBrowser.extensions).sort()),
        ['actionClick', 'actions', 'checkUpdates', 'installFile', 'loadUnpacked', 'on', 'openManager', 'openStore', 'remove', 'reviewUpdate', 'setEnabled', 'setSupport', 'state', 'storeInstall', 'storePage']);
      assert.deepEqual(await ui.evaluate(() => Object.keys(window.tagentBrowser.page).sort()), ['find', 'on', 'resetZoom', 'stopFind', 'zoom']);
      assert.deepEqual(await ui.evaluate(() => Object.keys(window.tagentBrowser.tabs).sort()),
        ['activate', 'back', 'close', 'create', 'detach', 'forward', 'list', 'move', 'moveToWindow', 'navigate', 'on', 'reload', 'reopenClosed', 'stop', 'windows']);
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

    await t.test('the tab strip is the title bar: room for the traffic lights, drag regions, no room for them in full screen', async () => {
      const win = await app.evaluate(({ BrowserWindow }) => {
        const front = BrowserWindow.getAllWindows()[0];
        return { buttons: front.getWindowButtonPosition(), outer: front.getBounds().height, inner: front.getContentBounds().height, title: front.getTitle() };
      });
      assert.deepEqual(win.buttons, { x: 13, y: 13 });
      assert.equal(win.outer, win.inner, 'no title bar above the page');
      assert.equal(win.title, 'T-Agent Browser');
      const strip = () => ui.evaluate(() => {
        const style = node => getComputedStyle(node);
        const node = document.getElementById('strip');
        return {
          height: node.getBoundingClientRect().height, left: style(node).paddingLeft, region: style(node).webkitAppRegion,
          tab: style(node.querySelector('.tab')).webkitAppRegion, button: style(document.getElementById('new')).webkitAppRegion,
          room: node.querySelector('.dragRoom').getBoundingClientRect().width >= 40,
        };
      });
      const normal = { height: 40, left: '80px', region: 'drag', tab: 'no-drag', button: 'no-drag', room: true };
      assert.deepEqual(await until(strip, s => s.left === '80px', 'the room for the traffic lights'), normal);
      // The event is sent by hand: a real full screen would take over the screen of this Mac.
      const send = name => app.evaluate(({ BrowserWindow }, event) => { BrowserWindow.getAllWindows()[0].emit(event); }, name);
      await send('enter-full-screen');
      await until(strip, s => s.left === '8px', 'the room to go in full screen');
      await send('leave-full-screen');
      assert.deepEqual(await until(strip, s => s.left === '80px', 'the room to come back'), normal);
      assert.equal((await ui.evaluate(() => window.tagentBrowser.chrome.state())).windowButtons, true);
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
      // The question is a native dialog (site-host.js): answered with Block here.
      await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false }); });
      // A page behind the others is asked when it is shown, so it is asked from a new tab in front (with an address no other tab has).
      const address = `${base}/a.html?asks`;
      await ui.evaluate(url => window.tagentBrowser.tabs.create(url), address);
      await until(list, s => s.tabs.some(tab => tab.url === address && tab.title === 'Page A' && !tab.loading), 'the page that asks');
      const answer = await inContents(address, `new Promise(resolve => navigator.geolocation.getCurrentPosition(
        () => resolve('granted'), error => resolve('denied:' + error.code)))`);
      assert.equal(answer, 'denied:1');
      assert.equal(await inContents(address, 'Notification.requestPermission()'), 'denied');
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


// Item 1.2: windows, moving tabs, the closed-tab stack and the session file, with one profile folder shared by the launches of this test.
test('T-Agent Browser tabs and windows: reorder, a tab to a new window and between windows, reopen a closed tab, restore after a crash and after a quit', { timeout: 240000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-app-'));
  const sessionFile = path.join(userData, 'session.json');
  let app = null;
  const launch = async startUrl => {
    app = await _electron.launch({
      executablePath: ELECTRON,
      args: [APP],
      env: { ...process.env, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_START_URL: startUrl || '' },
      timeout: 60000,
    });
    await uiWindow(app);
    return app;
  };
  // The UI windows are found in the main process (they are the pages of ui/dist/index.html); a call runs in the page of one of them.
  const uiIds = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter(c => c.getURL().endsWith('ui/dist/index.html')).map(c => c.id));
  const call = (uiId, code) => app.evaluate(({ webContents }, [id, source]) => { const c = webContents.fromId(id); return c && !c.isDestroyed() ? c.executeJavaScript(source) : undefined; }, [uiId, code]);
  // Every window as { ui, windowId, tabs, activeId }, in the order the windows were opened.
  const windows = async () => {
    const out = [];
    for (const ui of await uiIds()) {
      // A window on its way out is not one of the windows any more (it may go between the listing and the question: a close of the person's
      // own finishes a moment after the call). Any other error is a real one.
      const state = await call(ui, 'window.tagentBrowser.tabs.list()').catch(error => { if (!isClosingWindowError(error)) throw error; });
      if (state) out.push({ ui, ...state });
    }
    return out.sort((a, b) => a.windowId - b.windowId);
  };
  const urlsOf = win => win.tabs.map(tab => tab.url.replace(base, ''));
  const loadedPages = () => app.evaluate(({ webContents }, prefix) => webContents.getAllWebContents().filter(c => c.getURL().startsWith(prefix)).map(c => c.getURL()), base);
  const readSession = () => { try { return JSON.parse(fs.readFileSync(sessionFile, 'utf8')); } catch { return null; } };
  const reopenFromMenu = () => app.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu().getMenuItemById('reopenClosed');
    item.click();
    return { label: item.label, accelerator: item.accelerator };
  });
  try {
    await launch(`${base}/a.html`);
    let [w1] = await until(windows, list => list.length === 1 && list[0].tabs.length === 1 && list[0].tabs[0].title === 'Page A', 'the first window with Page A');
    const ui1 = w1.ui;
    const idA = w1.tabs[0].id;
    const idB = (await call(ui1, `window.tagentBrowser.tabs.create(${JSON.stringify(`${base}/b.html`)})`)).id;
    const idD = (await call(ui1, `window.tagentBrowser.tabs.create(${JSON.stringify(`${base}/d.html`)})`)).id;
    await until(windows, list => list[0].tabs.map(tab => tab.title).join() === 'Page A,Page B,Page D', 'three tabs loaded');
    assert.equal(new Set([idA, idB, idD]).size, 3);

    await t.test('reorder: a tab moves to a new place, the UI hears it, an unknown tab and a bad index do nothing harmful', async () => {
      assert.equal(await call(ui1, `window.tagentBrowser.tabs.move(${idD}, 0)`), 0);
      assert.deepEqual((await windows())[0].tabs.map(tab => tab.id), [idD, idA, idB]);
      // The plain-HTML strip listens to "moved": its order follows without a reload.
      const strip = () => call(ui1, "[...document.querySelectorAll('.tab .title')].map(n => n.textContent).join()");
      await until(strip, text => text === 'Page D,Page A,Page B', 'the strip to follow the move');
      assert.equal(await call(ui1, 'window.tagentBrowser.tabs.move(9999, 0)'), null);
      assert.equal(await call(ui1, `window.tagentBrowser.tabs.move(${idB}, 99)`), 2, 'the place is clamped');
      assert.equal((await windows())[0].activeId, idD, 'the active tab stays active');
    });

    await t.test('drag out: a tab goes to a new window, keeping its id and its page; a window\'s only tab stays', async () => {
      // Give the tab some history first, to prove that the very same page moved and was not loaded again.
      await call(ui1, `window.tagentBrowser.tabs.navigate(${idB}, ${JSON.stringify(`${base}/d.html`)})`);
      await until(async () => (await windows())[0].tabs.find(tab => tab.id === idB), tab => tab.title === 'Page D' && tab.canGoBack, 'tab B to navigate');
      const before = await loadedPages();
      const newId = await call(ui1, `window.tagentBrowser.tabs.detach(${idB}, { x: 60, y: 70 })`);
      assert.ok(Number.isInteger(newId));
      const list = await until(windows, l => l.length === 2 && l[1].tabs.length === 1, 'the new window with the tab');
      w1 = list[0];
      assert.deepEqual(list[0].tabs.map(tab => tab.id), [idD, idA]);
      assert.equal(list[1].windowId, newId);
      assert.equal(list[1].tabs[0].id, idB, 'the tab keeps its id');
      assert.equal(list[1].tabs[0].canGoBack, true, 'and its history');
      assert.equal(list[1].activeId, idB);
      assert.deepEqual(await loadedPages(), before, 'no page was loaded again or closed');
      assert.equal(await call(list[1].ui, `window.tagentBrowser.tabs.detach(${idB}, null)`), null, 'the only tab of a window stays');
      assert.equal((await windows()).length, 2);
      assert.equal(await call(ui1, 'window.tagentBrowser.tabs.detach(424242, null)'), null);
      // Each window shows exactly one tab view.
      const visible = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => w.contentView.children.filter(view => view.getVisible()).length));
      assert.deepEqual(visible, [1, 1]);
    });

    await t.test('between windows: a tab joins another window at a place, the source window picks a new active tab, a request cannot reach a tab of another window', async () => {
      const [first, second] = await windows();
      const list = await call(first.ui, 'window.tagentBrowser.tabs.windows()');
      assert.deepEqual(list.map(entry => [entry.windowId, entry.tabCount]), [[first.windowId, 2], [second.windowId, 1]]);
      assert.equal(await call(first.ui, `window.tagentBrowser.tabs.moveToWindow(${idD}, ${second.windowId}, 0)`), true);
      const after = await until(windows, l => l.length === 2 && l[1].tabs.length === 2, 'the tab to arrive');
      assert.deepEqual(after[1].tabs.map(tab => tab.id), [idD, idB]);
      assert.equal(after[1].activeId, idD, 'the arriving tab is active');
      assert.deepEqual(after[0].tabs.map(tab => tab.id), [idA]);
      assert.equal(after[0].activeId, idA, 'the source picked its remaining tab');
      assert.equal(await call(first.ui, `window.tagentBrowser.tabs.moveToWindow(${idD}, ${second.windowId}, 0)`), false, 'the tab is not in this window any more');
      assert.equal(await call(first.ui, `window.tagentBrowser.tabs.moveToWindow(${idA}, ${first.windowId}, 0)`), false, 'not into itself');
      assert.equal(await call(first.ui, `window.tagentBrowser.tabs.moveToWindow(${idA}, 999, 0)`), false, 'not into a window that does not exist');
      assert.equal(await call(first.ui, `window.tagentBrowser.tabs.close(${idB})`), false, 'a tab of another window cannot be closed from here');
      assert.equal((await windows())[1].tabs.length, 2);
    });

    await t.test('reopen a closed tab (the File menu item, Cmd+Shift+T): old window and place, else the front window, else a new window', async () => {
      const [first, second] = await windows();
      // Close the second tab of window 2 (tab B, at place 1) and bring it back: same window, same place, a new tab with the same page.
      assert.equal(await call(second.ui, `window.tagentBrowser.tabs.close(${idB})`), true);
      await until(windows, l => l[1].tabs.length === 1, 'tab B to close');
      assert.deepEqual(await reopenFromMenu(), { label: 'Reopen Closed Tab', accelerator: 'CmdOrCtrl+Shift+T' });
      const back = await until(windows, l => l[1].tabs.length === 2, 'the closed tab to come back');
      assert.equal(back[1].tabs[1].url, `${base}/d.html`, 'tab B had navigated to Page D');
      assert.equal(back[1].activeId, back[1].tabs[1].id, 'it is the active tab');
      assert.equal(await call(second.ui, 'window.tagentBrowser.tabs.reopenClosed()'), null, 'the stack is empty again');

      // Close the only tab of window 1: the window goes away; the tab comes back at the end of the window that is left.
      call(first.ui, `window.tagentBrowser.tabs.close(${idA})`).catch(() => {});
      await until(windows, l => l.length === 1, 'window 1 to close with its last tab');
      const reopened = await call(second.ui, 'window.tagentBrowser.tabs.reopenClosed()');
      assert.equal(reopened.url, `${base}/a.html`);
      const end = await until(windows, l => l.length === 1 && l[0].tabs.length === 3, 'the tab to come back in the window that is left');
      assert.equal(end[0].tabs[2].url, `${base}/a.html`);

      // No window at all: a closed window's tabs come back in a new window.
      await app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.close(); });
      await until(async () => (await windows()).length, n => n === 0, 'every window to close');
      assert.deepEqual(await reopenFromMenu(), { label: 'Reopen Closed Tab', accelerator: 'CmdOrCtrl+Shift+T' });
      const fresh = await until(windows, l => l.length === 1 && l[0].tabs.length === 1, 'a new window with the newest closed tab');
      assert.equal(fresh[0].tabs[0].url, `${base}/d.html`, 'the first tab of the closed window is the first one out');
      await reopenFromMenu();
      await reopenFromMenu();
      const all = await until(windows, l => l.length === 1 && l[0].tabs.length === 3, 'the whole window to come back tab by tab');
      assert.deepEqual(urlsOf(all[0]), ['/d.html', '/d.html', '/a.html'], 'in their old order');
    });

    // Set up a known state for the crash: one window with three tabs (the second one active), written by the periodic save.
    let [w] = await windows();
    await call(w.ui, `window.tagentBrowser.tabs.navigate(${w.tabs[0].id}, ${JSON.stringify(`${base}/b.html`)})`);
    await call(w.ui, `window.tagentBrowser.tabs.activate(${w.tabs[1].id})`);
    [w] = await until(windows, l => l[0].tabs[0].title === 'Page B' && l[0].tabs.every(tab => tab.title) && l[0].activeId === l[0].tabs[1].id, 'the state to settle');
    const expectedUrls = w.tabs.map(tab => tab.url);
    const expectedTitles = w.tabs.map(tab => tab.title);
    const expectedActive = w.tabs.findIndex(tab => tab.id === w.activeId);
    // The titles too: the file is written a moment after a change, and one write may have the new address while a title is still on its way.
    const expectedSaved = JSON.stringify(expectedUrls.map((url, i) => ({ url, title: expectedTitles[i] })));
    await until(async () => readSession(), session => session && session.windows.length === 1 && JSON.stringify(session.windows[0].tabs.map(({ url, title }) => ({ url, title }))) === expectedSaved
      && session.windows[0].activeIndex === expectedActive, 'the session file to hold the state');

    await t.test('the session file: version 1, windows, tabs with address and title, the active place, a position, mode 0600, no temporary file', async () => {
      const session = readSession();
      assert.equal(session.version, 1);
      assert.equal(session.windows.length, 1);
      assert.deepEqual(session.windows[0].tabs, expectedUrls.map((url, i) => ({ url, title: expectedTitles[i] })));
      assert.equal(session.windows[0].activeIndex, expectedActive);
      assert.ok(session.windows[0].bounds && Number.isInteger(session.windows[0].bounds.width));
      assert.equal(fs.statSync(sessionFile).mode & 0o777, 0o600);
      assert.ok(!fs.existsSync(`${sessionFile}.tmp`));
      assert.equal(session.focusedIndex, 0);
    });

    await t.test('restore after a crash (the app is killed, not quit): the windows, tabs and active tab come back; only the active page loads', async () => {
      const child = app.process();
      const gone = new Promise(resolve => child.once('exit', resolve));
      child.kill('SIGKILL');
      await gone;
      app = null;
      await launch('');
      const [restored] = await until(windows, l => l.length === 1 && l[0].tabs.length === expectedUrls.length, 'the window to come back');
      assert.deepEqual(restored.tabs.map(tab => tab.url), expectedUrls);
      assert.deepEqual(restored.tabs.map(tab => tab.title).sort(), expectedTitles.slice().sort(), 'titles are shown before the pages load');
      assert.equal(restored.tabs.findIndex(tab => tab.id === restored.activeId), expectedActive);
      await until(loadedPages, pages => pages.length >= 1, 'the active page to load');
      await new Promise(resolve => setTimeout(resolve, 600));
      assert.deepEqual(await loadedPages(), [expectedUrls[expectedActive]], 'the other tabs are not loaded yet');
      // Showing another tab loads its page.
      const other = restored.tabs.find(tab => tab.id !== restored.activeId);
      await call(restored.ui, `window.tagentBrowser.tabs.activate(${other.id})`);
      await until(loadedPages, pages => pages.includes(other.url), 'the shown tab to load its page');
    });

    await t.test('restore after a quit: the state of the last moment is written as the app quits (no waiting for the delay)', async () => {
      const [before] = await windows();
      await call(before.ui, `window.tagentBrowser.tabs.create(${JSON.stringify(`${base}/c.html`)})`);
      await app.close();
      app = null;
      assert.ok(readSession().windows[0].tabs.some(tab => tab.url === `${base}/c.html`), 'the new tab is in the file');
      await launch(`${base}/b.html`);
      const [again] = await until(windows, l => l.length === 1 && l[0].tabs.length === expectedUrls.length + 2, 'the window with the new tab and the start page');
      assert.deepEqual(again.tabs.map(tab => tab.url.replace(base, '')).slice(0, expectedUrls.length + 1), [...expectedUrls, `${base}/c.html`].map(url => url.replace(base, '')));
      assert.equal(again.tabs[again.tabs.length - 1].url, `${base}/b.html`, 'the start page of the environment is one more tab');
      assert.equal(again.activeId, again.tabs[again.tabs.length - 1].id);
    });

    await t.test('a damaged session file starts a normal window; the backup is used when the main file is cut off', async () => {
      await app.close();
      app = null;
      fs.writeFileSync(sessionFile, '{"version":1,"windows":[{"tabs":[{"url":"https://');
      fs.rmSync(`${sessionFile}.bak`, { force: true });
      await launch(`${base}/a.html`);
      const [only] = await until(windows, l => l.length === 1 && l[0].tabs.length === 1, 'one window with the start page');
      assert.equal(only.tabs[0].url, `${base}/a.html`);
      await until(async () => readSession(), session => session && session.windows[0].tabs[0].url === `${base}/a.html`, 'a good session file to replace the damaged one');
    });
  } finally {
    if (app) await app.close().catch(() => {});
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

// Item 1.3: the menu bar, per-site zoom that survives a restart, and Find in page. Menu items are triggered by id (the headless app has no
// keyboard focus, and a native menu cannot be clicked from Playwright); the accelerators themselves are checked in test/browser-app-menu.test.js.
test('T-Agent Browser menu: top-level menus, zoom remembered per site across a restart, Find in page', { timeout: 120000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-menu-'));
  const launch = startUrl => _electron.launch({
    executablePath: ELECTRON,
    args: [APP],
    env: { ...process.env, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_START_URL: startUrl },
    timeout: 60000,
  });
  const click = (app, id) => app.evaluate(({ Menu }, itemId) => { Menu.getApplicationMenu().getMenuItemById(itemId).click(); }, id);
  const zoomFactor = app => app.evaluate(({ webContents }) => {
    const found = webContents.getAllWebContents().find(c => /^http:/.test(c.getURL()));
    return found ? found.getZoomFactor() : null;
  });
  let app;
  try {
    app = await launch(`${base}/f.html`);
    let ui = await uiWindow(app);
    await until(() => ui.evaluate(() => window.tagentBrowser.tabs.list()), s => s.tabs.length === 1 && s.tabs[0].title === 'Find page', 'the page to load');

    await t.test('the application menu has the expected top-level menus and key items', async () => {
      const titles = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.map(item => item.label));
      assert.deepEqual(titles.slice(1), ['File', 'Edit', 'View', 'History', 'Bookmarks', 'Window', 'Help']);
      const accelerators = await app.evaluate(({ Menu }) => ['newTab', 'find', 'zoomIn', 'back', 'devTools', 'selectNextTab']
        .map(id => { const item = Menu.getApplicationMenu().getMenuItemById(id); return [id, item && item.accelerator]; }));
      assert.deepEqual(accelerators, [['newTab', 'CmdOrCtrl+T'], ['find', 'CmdOrCtrl+F'], ['zoomIn', 'CmdOrCtrl+='], ['back', 'CmdOrCtrl+['],
        ['devTools', 'Alt+CmdOrCtrl+I'], ['selectNextTab', 'Ctrl+Tab']]);
    });

    await t.test('New Tab, Next Tab and Close Tab from the menu work on the window', async () => {
      const list = () => ui.evaluate(() => window.tagentBrowser.tabs.list());
      await click(app, 'newTab');
      let state = await until(list, s => s.tabs.length === 2, 'New Tab to add a tab');
      assert.equal(state.activeId, state.tabs[1].id);
      await click(app, 'selectNextTab');
      state = await list();
      assert.equal(state.activeId, state.tabs[0].id, 'Select Next Tab wraps to the first tab');
      await click(app, 'selectTab2');
      assert.equal((await list()).activeId, state.tabs[1].id);
      await click(app, 'closeTab');
      await until(list, s => s.tabs.length === 1 && s.activeId === state.tabs[0].id, 'Close Tab to close the active tab');
    });

    await t.test('Zoom In, Zoom Out and Actual Size work on the active tab, and the level is written for the host', async () => {
      assert.equal(await zoomFactor(app), 1);
      await click(app, 'zoomIn');
      await click(app, 'zoomIn');
      assert.equal(await until(() => zoomFactor(app), f => f === 1.25, 'the zoom level 125%'), 1.25);
      await click(app, 'zoomOut');
      assert.equal(await zoomFactor(app), 1.1);
      await click(app, 'zoomIn');
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(userData, 'zoom.json'), 'utf8')).hosts, { '127.0.0.1': 125 });
    });

    await t.test('Find in page: the menu opens the bar, typing counts the matches, Escape closes it', async () => {
      await click(app, 'find');
      await until(() => ui.evaluate(() => document.getElementById('find').classList.contains('open')), Boolean, 'the find bar to open');
      await ui.fill('#findText', 'needle');
      await until(() => ui.evaluate(() => document.getElementById('findCount').textContent), text => text === '1/3', 'three matches');
      await click(app, 'findNext');
      await until(() => ui.evaluate(() => document.getElementById('findCount').textContent), text => text === '2/3', 'the second match');
      await click(app, 'findPrevious');
      await until(() => ui.evaluate(() => document.getElementById('findCount').textContent), text => text === '1/3', 'back to the first match');
      await ui.press('#findText', 'Escape');
      assert.equal(await ui.evaluate(() => document.getElementById('find').classList.contains('open')), false);
    });

    await t.test('Open Location focuses the address field', async () => {
      await click(app, 'openLocation');
      await until(() => ui.evaluate(() => document.activeElement && document.activeElement.id), id => id === 'address', 'the address field to take the focus');
    });

    // Item 1.2 + 1.3 together: the menu acts on the window in front, with the real New Window and Reopen Closed Tab handlers.
    await t.test('New Window (Cmd+N) opens a second window; zoom and find work in it too', async () => {
      const windowCount = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
      assert.equal(await windowCount(), 1);
      await click(app, 'newWindow');
      await until(windowCount, n => n === 2, 'New Window to open a second window');
      // The new window in front: load the find page into its tab through its UI.
      const uis = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter(c => c.getURL().endsWith('ui/dist/index.html')).map(c => c.id).sort((a, b) => a - b));
      const run = (id, code) => app.evaluate(({ webContents }, [uiId, source]) => webContents.fromId(uiId).executeJavaScript(source), [id, code]);
      const [, second] = await until(uis, ids => ids.length === 2, 'two UI pages');
      await until(() => run(second, 'window.tagentBrowser.tabs.list().then(s => s.tabs.length)'), n => n === 1, 'the first tab of the second window');
      await run(second, `window.tagentBrowser.tabs.list().then(s => window.tagentBrowser.tabs.navigate(s.activeId, ${JSON.stringify(`${base}/f.html`)}))`);
      const factors = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter(c => /^http:/.test(c.getURL())).map(c => c.getZoomFactor()));
      await until(factors, list => list.length === 2, 'both windows to show a page');
      // Same host: Chromium shares the level of a host; the menu acts on the front window's tab and the file keeps one level for the host.
      await click(app, 'zoomIn');
      await until(factors, list => list.length === 2 && list.every(f => f === 1.5), 'zoom in on the front (second) window');
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(userData, 'zoom.json'), 'utf8')).hosts, { '127.0.0.1': 150 });
      await click(app, 'zoomOut');
      await until(factors, list => list.every(f => f === 1.25), 'zoom out back to 125%');
      await click(app, 'find');
      await until(() => run(second, "document.getElementById('find').classList.contains('open')"), Boolean, 'the find bar of the second window');
      const [firstUi] = await uis();
      assert.equal(await run(firstUi, "document.getElementById('find').classList.contains('open')"), false, 'the first window shows no find bar');
    });

    await t.test('Reopen Closed Tab (Cmd+Shift+T) from the menu brings back a closed tab', async () => {
      const uis = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter(c => c.getURL().endsWith('ui/dist/index.html')).map(c => c.id).sort((a, b) => a - b));
      const run = (id, code) => app.evaluate(({ webContents }, [uiId, source]) => webContents.fromId(uiId).executeJavaScript(source), [id, code]);
      const [, second] = await uis();
      const count = () => run(second, 'window.tagentBrowser.tabs.list().then(s => s.tabs.length)');
      await click(app, 'newTab');
      await until(count, n => n === 2, 'New Tab in the front window');
      await run(second, 'window.tagentBrowser.tabs.list().then(s => window.tagentBrowser.tabs.navigate(s.activeId, ' + JSON.stringify(`${base}/b.html`) + '))');
      await until(() => run(second, 'window.tagentBrowser.tabs.list().then(s => s.tabs.map(t => t.title))'), titles => titles.includes('Page B'), 'Page B');
      await click(app, 'closeTab');
      await until(count, n => n === 1, 'Close Tab');
      await click(app, 'reopenClosed');
      await until(() => run(second, 'window.tagentBrowser.tabs.list().then(s => s.tabs.map(t => t.url))'), urls => urls.some(url => url.endsWith('/b.html')), 'the closed tab to come back');
    });

    await t.test('Cmd+Left goes Back outside a text field and leaves the key to a text field', async () => {
      const uis = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter(c => c.getURL().endsWith('ui/dist/index.html')).map(c => c.id).sort((a, b) => a - b));
      const run = (id, code) => app.evaluate(({ webContents }, [uiId, source]) => webContents.fromId(uiId).executeJavaScript(source), [id, code]);
      await app.evaluate(({ BrowserWindow }) => { const all = BrowserWindow.getAllWindows(); for (const w of all.slice(1)) w.close(); });
      await until(uis, ids => ids.length === 1, 'the second window to close');
      const [first] = await uis();
      const state = () => run(first, 'window.tagentBrowser.tabs.list()');
      const { activeId, tabs: others } = await state();
      for (const tab of others.filter(tab => tab.id !== activeId)) await run(first, `window.tagentBrowser.tabs.close(${tab.id})`);
      await until(state, s => s.tabs.length === 1, 'one tab left');
      await run(first, `window.tagentBrowser.tabs.navigate(${activeId}, ${JSON.stringify(`${base}/f.html`)})`);
      await until(state, s => s.tabs[0].title === 'Find page', 'the find page');
      await run(first, `window.tagentBrowser.tabs.navigate(${activeId}, ${JSON.stringify(`${base}/b.html`)})`);
      await until(state, s => s.tabs[0].title === 'Page B' && s.tabs[0].canGoBack, 'Page B with a history');
      // The key arrives as Electron reports a real one (before-input-event of the tab); sendInputEvent does not pass through it.
      const press = () => app.evaluate(({ webContents }, id) => {
        const c = webContents.getAllWebContents().find(w => w.getURL().endsWith('/b.html') || w.getURL().endsWith('/f.html')) ;
        c.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', key: 'ArrowLeft', meta: true, alt: false, shift: false, control: false, isAutoRepeat: false });
      }, activeId);
      await press();
      await until(state, s => s.tabs.find(tab => tab.id === activeId).title === 'Find page', 'Back with Cmd+Left');
      // Now focus a text field of the page: the key must not navigate.
      await app.evaluate(({ webContents }) => { const c = webContents.getAllWebContents().find(w => w.getURL().endsWith('/f.html')); return c.executeJavaScript("document.getElementById('field').focus()"); });
      await press();
      await new Promise(resolve => setTimeout(resolve, 600));
      assert.equal((await state()).tabs.find(tab => tab.id === activeId).title, 'Find page', 'no Back from inside a text field');
    });

    await app.close();
    app = null;

    await t.test('after a restart with the same profile, the site opens at the remembered level, and Actual Size forgets it', async () => {
      app = await launch(`${base}/f.html`);
      ui = await uiWindow(app);
      assert.equal(await until(() => zoomFactor(app), f => f === 1.25, 'the remembered zoom level'), 1.25);
      await click(app, 'actualSize');
      assert.equal(await zoomFactor(app), 1);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(userData, 'zoom.json'), 'utf8')).hosts, {});
    });
  } finally {
    if (app) await app.close().catch(() => {});
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

// ---- Item E.1: Chrome extension support ---------------------------------------------------------------------------------------------
const { makeCrx3 } = require('./fixtures/browser-extensions/make-crx');
const EXTENSION_FIXTURE = path.join(__dirname, 'fixtures', 'browser-extensions', 'ta-test-extension');

// A page server that also collects what the test extension's service worker and content script report (POST /__report).
function startReportServer() {
  const reports = [];
  const pages = {
    '/a.html': '<!doctype html><title>Page A</title><p>a</p>',
    '/b.html': '<!doctype html><title>Page B</title><p>b</p>',
    '/c.html': '<!doctype html><title>Page C</title><p>c</p>',
    '/d.html': '<!doctype html><title>Page D</title><p>d</p>',
    '/e.html': '<!doctype html><title>Page E</title><p>e</p>',
  };
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/__report') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => { try { reports.push(JSON.parse(body)); } catch { /* ignore */ } res.writeHead(200); res.end('ok'); });
        return;
      }
      const page = pages[req.url.split('?')[0]];
      if (!page) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(page);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, reports }));
  });
}

// A copy of the test extension that reports to `base`.
function copyFixture(base, dir) {
  fs.cpSync(EXTENSION_FIXTURE, dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.js'), `self.TA_REPORT = ${JSON.stringify(`${base}/__report`)};\n`);
  return dir;
}

test('Extension support (item E.1): off by default, and it loads nothing while off', { timeout: 120000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const { server, reports } = await startReportServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-ext-off-'));
  const source = copyFixture(base, fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-ext-src-')));
  let app;
  try {
    app = await _electron.launch({
      executablePath: ELECTRON,
      args: [APP],
      env: { ...process.env, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_START_URL: `${base}/a.html`, TAGENT_BROWSER_EXTENSION_PICK: source },
      timeout: 60000,
    });
    const ui = await uiWindow(app);
    await until(() => ui.evaluate(() => window.tagentBrowser.tabs.list()), s => s.tabs.length === 1 && s.tabs[0].title === 'Page A', 'the first page');
    const state = await ui.evaluate(() => window.tagentBrowser.extensions.state());
    assert.deepEqual({ supportEnabled: state.supportEnabled, settingEnabled: state.settingEnabled, count: state.extensions.length }, { supportEnabled: false, settingEnabled: false, count: 0 });
    assert.equal(fs.existsSync(path.join(userData, 'browser-settings.json')), false, 'no settings file is written by the default');
    // Nothing of the library is loaded: no module, no preload script of the session, no toolbar button.
    const loaded = await app.evaluate(({ session }) => ({
      modules: Object.keys(process.mainModule.constructor._cache).filter(file => file.includes('electron-chrome-extensions')).length,
      // the browser's own pages (item 1.5) and the swipe gesture register their preload; the extension library registers none
      preloads: session.fromPartition('persist:tagent-browser').getPreloadScripts().filter(script => !['ta-internal-pages', 'ta-swipe'].includes(script.id)).length,
    }));
    assert.deepEqual(loaded, { modules: 0, preloads: 0 });
    assert.deepEqual(await ui.evaluate(() => window.tagentBrowser.extensions.actions()), []);
    assert.equal(await ui.evaluate(() => document.querySelectorAll('#actions button').length), 0);
    // Every request but "turn it on" is refused while it is off.
    assert.match((await ui.evaluate(() => window.tagentBrowser.extensions.loadUnpacked())).error, /Extension support is off/);
    assert.match((await ui.evaluate(() => window.tagentBrowser.extensions.installFile())).error, /Extension support is off/);
    assert.equal(fs.existsSync(path.join(userData, 'Default', 'Extensions')), false, 'nothing was installed');
    assert.equal(reports.length, 0);
    // The Window menu has the Extensions entry; it opens the browser's own page in a tab.
    assert.equal(await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('extensions').label), 'Extensions');
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('extensions').click());
    const manager = await until(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter(c => c.getURL() === 'tagent-browser://extensions/').map(c => c.id)), ids => ids.length === 1, 'the Extensions page');
    const inManager = code => app.evaluate(({ webContents }, [id, source]) => webContents.fromId(id).executeJavaScript(source), [manager[0], code]);
    assert.equal(await until(() => inManager("document.getElementById('supportMeta')?.textContent || ''"), text => text.length > 0, 'the page to show the state'), 'Off. Extensions do not run.');
    assert.equal(await inManager("document.getElementById('installFile')"), null);
    assert.equal(await inManager('[typeof require, typeof process, typeof ipcRenderer, typeof tagentBrowser.tabs, typeof tagentBrowser.extensions.storeInstall].join(",")'), 'undefined,undefined,undefined,undefined,undefined');
    // A web page cannot reach the extension surface.
    const page = await app.evaluate(({ webContents }, wanted) => webContents.getAllWebContents().find(c => c.getURL() === wanted).executeJavaScript('typeof tagentBrowser'), `${base}/a.html`);
    assert.equal(page, 'undefined');
    // Turning the setting on is written to the file and applies at the next start.
    const turned = await inManager("window.tagentBrowser.extensions.setSupport(true)");
    assert.deepEqual({ supportEnabled: turned.supportEnabled, settingEnabled: turned.settingEnabled, restartNeeded: turned.restartNeeded }, { supportEnabled: false, settingEnabled: true, restartNeeded: true });
    assert.equal(JSON.parse(fs.readFileSync(path.join(userData, 'browser-settings.json'), 'utf8')).extensions.enabled, true);
    await inManager("window.tagentBrowser.extensions.setSupport(false)");
    assert.equal(JSON.parse(fs.readFileSync(path.join(userData, 'browser-settings.json'), 'utf8')).extensions.enabled, false);
  } finally {
    if (app) await app.close().catch(() => {});
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

test('Extension support (item E.1): the test extension runs in the real tab and window model, the popup, the clipboard, disable, remove and restart', { timeout: 240000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const { server, reports } = await startReportServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-ext-on-'));
  const source = copyFixture(base, fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-ext-src-')));
  fs.writeFileSync(path.join(userData, 'browser-settings.json'), JSON.stringify({ version: 1, extensions: { enabled: true } }));
  let app;
  const launch = pick => _electron.launch({
    executablePath: ELECTRON,
    args: [APP],
    env: { ...process.env, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_START_URL: `${base}/a.html`, ...(pick ? { TAGENT_BROWSER_EXTENSION_PICK: pick } : {}) },
    timeout: 60000,
  });
  const count = kind => reports.filter(report => report.kind === kind).length;
  try {
    app = await launch(source);
    let ui = await uiWindow(app);
    const list = () => ui.evaluate(() => window.tagentBrowser.tabs.list());
    const ext = () => ui.evaluate(() => window.tagentBrowser.extensions.state());
    // The UI windows (our own pages) and their BrowserWindow ids; chrome.windows ids are these.
    const uiWindows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(w => !w.isDestroyed() && !w.webContents.isDestroyed() && w.webContents.getURL().endsWith('ui/dist/index.html')).map(w => w.id).sort((a, b) => a - b));
    const popupContents = code => app.evaluate(async ({ webContents }, source) => {
      const found = webContents.getAllWebContents().find(c => c.getURL().includes('/popup.html') && !c.isDestroyed());
      return found ? found.executeJavaScript(source) : '__no_popup__';
    }, code);
    const send = message => popupContents(`window.cmd(${JSON.stringify(message)})`);
    const tabContentsRun = (url, code) => app.evaluate(async ({ webContents }, [wanted, source]) => {
      const found = webContents.getAllWebContents().find(c => c.getURL() === wanted);
      return found ? found.executeJavaScript(source, false) : '__no_contents__';
    }, [url, code]);
    const readClipboard = () => app.evaluate(({ clipboard }) => clipboard.readText());
    const writeClipboard = text => app.evaluate(({ clipboard }, value) => clipboard.writeText(value), text);

    await t.test('installing from an unpacked folder copies it into the profile and loads it; its worker and content script run', async () => {
      await until(list, s => s.tabs.length === 1 && s.tabs[0].title === 'Page A', 'the first page');
      const result = await ui.evaluate(() => window.tagentBrowser.extensions.loadUnpacked());
      assert.equal(result.state.extensions.length, 1);
      const entry = result.state.extensions[0];
      assert.deepEqual({ name: entry.name, version: entry.version, enabled: entry.enabled, loaded: entry.loaded, error: entry.error, source: entry.source }, { name: 'T-Agent test extension', version: '1.0.0', enabled: true, loaded: true, error: null, source: 'folder' });
      assert.match(entry.id, /^[a-p]{32}$/);
      assert.ok(fs.existsSync(path.join(userData, 'Default', 'Extensions', entry.key, 'manifest.json')), 'the files are in the profile folder');
      await until(() => count('worker-started'), n => n >= 1, 'the service worker to start');
      // As in Chrome, a page that was open before the install gets the content script only when it loads again.
      const [{ id: tabId }] = (await list()).tabs;
      await ui.evaluate(id => window.tagentBrowser.tabs.reload(id), tabId);
      const content = await until(() => reports.find(report => report.kind === 'content-script'), Boolean, 'the content script to report');
      assert.equal(content.url, `${base}/a.html`);
      assert.equal(await tabContentsRun(`${base}/a.html`, "document.documentElement.getAttribute('data-ta-test-extension')"), 'content-ran');
      const list2 = JSON.parse(fs.readFileSync(path.join(userData, 'extensions.json'), 'utf8'));
      assert.equal(list2.extensions[0].id, entry.id, 'the id Electron gave is remembered');
    });

    await t.test('the toolbar shows the extension button, and clicking it opens the popup, which renders and gets a size', async () => {
      const button = await until(() => ui.evaluate(() => [...document.querySelectorAll('#actions button.action')].map(b => b.title)), titles => titles.length === 1, 'the toolbar button');
      assert.deepEqual(button, ['T-Agent test']);
      await ui.click('#actions button.action');
      await until(() => popupContents("document.getElementById('heading') && document.getElementById('heading').dataset.ready"), v => v === 'yes', 'the popup page to render');
      assert.equal(await popupContents('document.getElementById("heading").textContent'), 'T-Agent test popup');
      // The window is not shown in this test, so Chromium reports no preferred size: the host's fallback gives it a size after a short time.
      const size = await until(() => app.evaluate(({ BrowserWindow }) => {
        const popup = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/popup.html'));
        return popup ? popup.getBounds().width : 0;
      }), width => width === 400, 'the popup to get the fallback size');
      assert.equal(size, 400);
      // The popup page has no Node and no bridge to the browser's own IPC.
      assert.equal(await popupContents('[typeof require, typeof process, typeof tagentBrowser, typeof ipcRenderer].join(",")'), 'undefined,undefined,undefined,undefined');
      // A tab cannot ask for the extension surface (the Extensions page and the button IPC answer our own windows only).
      assert.equal(await tabContentsRun(`${base}/a.html`, 'typeof tagentBrowser + "," + typeof (window.chrome && (window.chrome.tabs || window.chrome.runtime && window.chrome.runtime.sendMessage))'), 'undefined,undefined');
    });

    await t.test('chrome.tabs.query and chrome.windows.getAll see the real tabs, with stable ids', async () => {
      const second = await ui.evaluate(url => window.tagentBrowser.tabs.create(url), `${base}/b.html`);
      await until(list, s => s.tabs.length === 2 && s.tabs[1].title === 'Page B' && s.activeId === second.id, 'Page B');
      const [windowId] = await uiWindows();
      const { tabs } = await send({ cmd: 'tabs-query' });
      assert.deepEqual(tabs.map(tab => tab.url).sort(), [`${base}/a.html`, `${base}/b.html`]);
      assert.ok(tabs.every(tab => tab.windowId === windowId), 'every tab is in the one window');
      assert.equal(tabs.find(tab => tab.url.endsWith('/b.html')).active, true);
      assert.equal(tabs.find(tab => tab.url.endsWith('/b.html')).index, 1);
      const all = await send({ cmd: 'windows-getAll' });
      assert.deepEqual(all.windows.map(win => [win.id, win.tabs.length]), [[windowId, 2]]);
    });

    let movedId;
    await t.test('a tab that moves to a new window keeps its id and is reported in its new window', async () => {
      const before = (await send({ cmd: 'tabs-query' })).tabs.find(tab => tab.url.endsWith('/b.html'));
      const { tabs } = await list();
      const bTab = tabs.find(tab => tab.title === 'Page B');
      const newWindow = await ui.evaluate(id => window.tagentBrowser.tabs.detach(id, null), bTab.id);
      assert.ok(Number.isInteger(newWindow), 'a new window opened');
      const windows = await until(uiWindows, ids => ids.length === 2, 'the second window');
      const after = await until(async () => (await send({ cmd: 'tabs-query' })).tabs.find(tab => tab.url.endsWith('/b.html')), tab => tab && tab.windowId === windows[1], 'the tab to be reported in the new window');
      assert.equal(after.id, before.id, 'the chrome.tabs id did not change');
      movedId = after.id;
      const all = await send({ cmd: 'windows-getAll' });
      assert.deepEqual(all.windows.map(win => [win.id, win.tabs.map(tab => tab.url.replace(base, ''))]).sort((a, b) => a[0] - b[0]), [[windows[0], ['/a.html']], [windows[1], ['/b.html']]]);
      // The first window's own active tab is its page; chrome.tabs.update(active) on the moved tab selects it in the second window.
      assert.equal((await send({ cmd: 'tabs-query' })).tabs.every(tab => tab.active), true, 'each window has one tab and it is the active one');
    });

    await t.test('chrome.tabs.create, update, remove and chrome.windows.create go through the window manager', async () => {
      const [first] = await uiWindows();
      // create: lands in the window the library names (the first one here), as a real tab with a UI event.
      const created = (await send({ cmd: 'tabs-create', url: `${base}/c.html` })).tab;
      assert.equal(created.windowId, first);
      const afterCreate = await until(list, s => s.tabs.some(tab => tab.url === `${base}/c.html`), 'the new tab in the strip');
      assert.equal(afterCreate.tabs.length, 2);
      await until(() => count('tab-created'), n => n >= 1, 'chrome.tabs.onCreated to reach the worker');
      // An extension's own page opens as a tab; a file address does not.
      const own = (await send({ cmd: 'tabs-create', url: 'popup.html' })).tab;
      assert.match(own.url || '', /^chrome-extension:\/\/[a-p]{32}\/popup\.html$|^$/);
      await until(list, s => s.tabs.some(tab => tab.url.startsWith('chrome-extension://')), 'the extension page in the strip');
      const refused = await send({ cmd: 'tabs-create', url: 'file:///etc/hosts' });
      assert.ok(refused.error, 'a file address is refused');
      assert.equal((await list()).tabs.some(tab => tab.url.startsWith('file:')), false);
      // update: navigation of the tab through the library.
      await send({ cmd: 'tabs-update', id: created.id, props: { url: `${base}/d.html` } });
      await until(list, s => s.tabs.some(tab => tab.title === 'Page D'), 'Page D after chrome.tabs.update');
      // file: and javascript: are refused on every path: chrome.tabs.update (the library loads the address itself), chrome.tabs.create, and a page.
      for (const bad of ['file:///etc/hosts', 'javascript:alert(1)']) {
        assert.ok((await send({ cmd: 'tabs-update', id: created.id, props: { url: bad } })).error, `chrome.tabs.update refuses ${bad}`);
      }
      assert.ok((await send({ cmd: 'tabs-create', url: 'file:///etc/hosts' })).error, 'chrome.tabs.create refuses file:');
      await tabContentsRun(`${base}/d.html`, "location.href = 'file:///etc/hosts'; 0");
      await new Promise(resolve => setTimeout(resolve, 500));
      const urlsNow = (await send({ cmd: 'tabs-query' })).tabs.map(tab => tab.url);
      assert.equal(urlsNow.some(url => /^(file|javascript):/.test(url)), false, 'no tab is on a file: address');
      assert.equal((await list()).tabs.some(tab => /^file:/.test(tab.url)), false);
      assert.ok(urlsNow.includes(`${base}/d.html`), 'the tab stayed on its page');
      // A normal update still works.
      await send({ cmd: 'tabs-update', id: created.id, props: { url: `${base}/e.html` } });
      await until(list, s => s.tabs.some(tab => tab.title === 'Page E'), 'Page E after a normal chrome.tabs.update');
      await send({ cmd: 'tabs-update', id: created.id, props: { url: `${base}/d.html` } });
      await until(list, s => s.tabs.some(tab => tab.title === 'Page D'), 'Page D again');
      // remove: closes the tab through the window manager (the closed-tab stack gets it, so Reopen Closed Tab brings it back).
      await send({ cmd: 'tabs-remove', id: created.id });
      await until(list, s => !s.tabs.some(tab => tab.title === 'Page D'), 'the tab to be closed');
      const reopened = await ui.evaluate(() => window.tagentBrowser.tabs.reopenClosed());
      assert.ok(reopened && reopened.url, 'the closed tab is on the closed-tab stack');
      assert.equal(reopened.url, `${base}/d.html`);
      // chrome.windows.create opens a window through the manager.
      const before = (await uiWindows()).length;
      const win = await send({ cmd: 'windows-create', url: `${base}/c.html` });
      assert.ok(Number.isInteger(win.id));
      await until(uiWindows, ids => ids.length === before + 1, 'the window of chrome.windows.create');
      await until(async () => (await send({ cmd: 'tabs-query' })).tabs.filter(tab => tab.windowId === win.id), tabs => tabs.length === 1 && tabs[0].url === `${base}/c.html`, 'its tab to be known to chrome.tabs');
    });

    const skipCopies = !systemClipboard && 'Chromium copies to the system pasteboard: set TA_TEST_SYSTEM_CLIPBOARD=1 on a computer nobody uses';
    await t.test('the clipboard: an extension copies from its offscreen document and its page; a web page cannot write without a click', { skip: skipCopies }, async () => {
      await writeClipboard('before');
      assert.equal((await send({ cmd: 'copy', text: 'from the offscreen document' })).result, 'copied');
      assert.equal(await readClipboard(), 'from the offscreen document');
      assert.equal(await popupContents("window.copyHere('from the extension page')"), 'copied');
      assert.equal(await readClipboard(), 'from the extension page');
      await writeClipboard('untouched');
      // Without a click Chromium asks to read the clipboard, which the person is asked about: answered with Block.
      await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false }); });
      const attempt = await tabContentsRun(`${base}/a.html`, "navigator.clipboard.writeText('from a web page').then(() => 'copied', e => 'denied: ' + e.name)");
      assert.match(attempt, /^denied: /, 'a web page keeps its denied permission');
      assert.equal(await readClipboard(), 'untouched');
    });

    await t.test('the profile has the preload of the extension documents', async () => {
      assert.deepEqual(await app.evaluate(({ session }) => {
        const profile = session.fromPartition('persist:tagent-browser');
        return [profile.getPreloadScripts().filter(script => !['ta-internal-pages', 'ta-swipe'].includes(script.id)).length >= 1];
      }), [true]);
    });

    await t.test('a badge set by the extension shows on its toolbar button', async () => {
      await send({ cmd: 'badge', text: '7' });
      const badge = await until(() => ui.evaluate(() => { const node = document.querySelector('#actions button.action .badge'); return node ? node.textContent : ''; }), text => text === '7', 'the badge');
      assert.equal(badge, '7');
    });

    await t.test('disable stops the extension on new pages and removes its button; enable brings it back', async () => {
      const key = (await ext()).extensions[0].key;
      const off = (await ui.evaluate(k => window.tagentBrowser.extensions.setEnabled(k, false), key)).state;
      assert.equal(off.extensions[0].enabled, false);
      assert.equal(off.extensions[0].loaded, false);
      assert.deepEqual(await until(() => ui.evaluate(() => window.tagentBrowser.extensions.actions()), a => a.length === 0, 'the button to go'), []);
      const [first] = await uiWindows();
      assert.ok(first);
      const tab = await ui.evaluate(url => window.tagentBrowser.tabs.create(url), `${base}/e.html`);
      await until(list, s => s.tabs.some(item => item.id === tab.id && item.title === 'Page E'), 'a new page after disabling');
      assert.equal(await tabContentsRun(`${base}/e.html`, "document.documentElement.getAttribute('data-ta-test-extension')"), null, 'the content script does not run any more');
      const on = (await ui.evaluate(k => window.tagentBrowser.extensions.setEnabled(k, true), key)).state;
      assert.equal(on.extensions[0].loaded, true);
      assert.equal(on.extensions[0].id, off.extensions[0].id, 'the same folder gives the same id');
      await until(() => ui.evaluate(() => document.querySelectorAll('#actions button.action').length), n => n === 1, 'the button to come back');
    });

    // Close the extra windows and leave a window with two tabs: the next start restores them, and the extension must know the restored tabs.
    await app.evaluate(({ BrowserWindow }) => { const ui2 = BrowserWindow.getAllWindows().filter(w => w.webContents.getURL().endsWith('ui/dist/index.html')).sort((a, b) => a.id - b.id); for (const w of ui2.slice(1)) w.close(); });
    await until(uiWindows, ids => ids.length === 1, 'one window left');
    await until(list, s => s.tabs.length >= 2, 'at least two tabs in the window');
    const savedUrls = (await list()).tabs.filter(tab => /^http:/.test(tab.url)).map(tab => tab.url).sort();
    assert.ok(savedUrls.length >= 2);
    await app.close();
    app = null;
    const workersBefore = count('worker-started');

    await t.test('after a restart the enabled extension loads again by itself, and the restored tabs (also the ones not loaded yet) are known to chrome.tabs', async () => {
      app = await launch('');
      ui = await uiWindow(app);
      await until(() => count('worker-started'), n => n > workersBefore, 'the service worker to start again');
      const state = await ext();
      assert.deepEqual([state.extensions.length, state.extensions[0].loaded, state.extensions[0].enabled], [1, true, true]);
      await ui.click('#actions button.action');
      await until(() => popupContents("document.getElementById('heading') && document.getElementById('heading').dataset.ready"), v => v === 'yes', 'the popup after the restart');
      const { tabs } = await until(() => send({ cmd: 'tabs-query' }), r => r.tabs && r.tabs.filter(tab => /^http:/.test(tab.url)).length >= savedUrls.length, 'the restored tabs in chrome.tabs');
      const urls = tabs.filter(tab => /^http:/.test(tab.url)).map(tab => tab.url).sort();
      for (const url of savedUrls) assert.ok(urls.includes(url), `chrome.tabs knows ${url}`);
      assert.equal(new Set(tabs.map(tab => tab.id)).size, tabs.length, 'every tab has its own id');
      const [windowId] = await uiWindows();
      assert.ok(tabs.every(tab => tab.windowId === windowId));
    });

    await t.test('remove unloads the extension and deletes its files and its list entry', async () => {
      const entry = (await ext()).extensions[0];
      const folder = path.join(userData, 'Default', 'Extensions', entry.key);
      assert.ok(fs.existsSync(folder));
      const after = (await ui.evaluate(k => window.tagentBrowser.extensions.remove(k), entry.key)).state;
      assert.deepEqual(after.extensions, []);
      assert.equal(fs.existsSync(folder), false);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(userData, 'extensions.json'), 'utf8')).extensions, []);
      await until(() => ui.evaluate(() => document.querySelectorAll('#actions button.action').length), n => n === 0, 'the button to go');
      assert.equal((await ui.evaluate(() => window.tagentBrowser.extensions.remove('ext-000000000000'))).error, 'Unknown extension');
      assert.equal((await ui.evaluate(() => window.tagentBrowser.extensions.remove('../..'))).error, 'Unknown extension');
    });

    await t.test('install from a .crx file unpacks it into the profile and loads it', async () => {
      const files = {};
      for (const name of fs.readdirSync(source)) files[name] = fs.readFileSync(path.join(source, name));
      files['manifest.json'] = Buffer.from(JSON.stringify({ ...JSON.parse(files['manifest.json'].toString()), name: 'Packed test extension', version: '2.0.0' }));
      const crx = path.join(userData, 'packed.crx');
      fs.writeFileSync(crx, makeCrx3(files));
      await app.evaluate((_electron, file) => { process.env.TAGENT_BROWSER_EXTENSION_PICK = file; }, crx);
      const result = await ui.evaluate(() => window.tagentBrowser.extensions.installFile());
      assert.equal(result.error, undefined);
      const entry = result.state.extensions[0];
      assert.deepEqual({ name: entry.name, version: entry.version, source: entry.source, loaded: entry.loaded }, { name: 'Packed test extension', version: '2.0.0', source: 'crx', loaded: true });
      await app.evaluate((_electron, file) => { process.env.TAGENT_BROWSER_EXTENSION_PICK = file; }, path.join(userData, 'missing.crx'));
      assert.ok((await ui.evaluate(() => window.tagentBrowser.extensions.installFile())).error, 'a file that is not there is an error, not a crash');
      await app.evaluate((_electron, file) => { process.env.TAGENT_BROWSER_EXTENSION_PICK = file; }, source);
      assert.equal(JSON.stringify((await ui.evaluate(() => window.tagentBrowser.extensions.state())).extensions.length), '1');
    });
  } finally {
    if (app) await app.close().catch(() => {});
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

test('Bookmarks, history and downloads (item 1.5): the star, the pages of the browser, the data requests, a real download', { timeout: 180000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const server = await new Promise(resolve => {
    const s = http.createServer((req, res) => {
      if (req.url.startsWith('/file.bin')) { res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="got.bin"' }); res.end('0123456789'); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><title>Data page ${req.url}</title><a id="dl" href="/file.bin">file</a><a id="internal" href="tagent-browser://history/">h</a>`);
    });
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-data-app-'));
  const downloadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-dl-'));
  let app;
  const launch = () => _electron.launch({
    executablePath: ELECTRON,
    args: [APP],
    env: { ...process.env, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_START_URL: `${base}/one` },
    timeout: 60000,
  });
  try {
    app = await launch();
    // The downloads go to a scratch folder instead of the person's Downloads.
    await app.evaluate(({ app: electronApp }, dir) => electronApp.setPath('downloads', dir), downloadsDir);
    const ui = await uiWindow(app);
    const list = () => ui.evaluate(() => window.tagentBrowser.tabs.list());
    await until(list, s => s.tabs.length === 1 && s.tabs[0].title === `Data page /one`, 'the first page');
    const contentsOf = prefix => app.evaluate(({ webContents }, wanted) => { const found = webContents.getAllWebContents().find(c => c.getURL().startsWith(wanted)); return found ? found.id : null; }, prefix);
    const inContents = (prefix, code) => app.evaluate(async ({ webContents }, [wanted, source]) => {
      const found = webContents.getAllWebContents().find(c => c.getURL().startsWith(wanted));
      return found ? found.executeJavaScript(source, true) : '__no_contents__';
    }, [prefix, code]);

    await t.test('history records top-level navigations of web pages, with titles, and the suggestions find them', async () => {
      const tab = (await list()).tabs[0];
      await ui.evaluate(([id, url]) => window.tagentBrowser.tabs.navigate(id, url), [tab.id, `${base}/two`]);
      await until(list, s => s.tabs[0].title === 'Data page /two', 'the second page');
      const history = await until(() => ui.evaluate(() => window.tagentBrowser.history.query({})), r => r.entries.length >= 2 && r.entries[0].title === 'Data page /two', 'the visits');
      assert.deepEqual(history.entries.slice(0, 2).map(entry => entry.url), [`${base}/two`, `${base}/one`]);
      assert.equal((await ui.evaluate(() => window.tagentBrowser.chrome.suggest('/two')))[0].url, `${base}/two`);
    });

    await t.test('the star adds and removes a bookmark, the bar flag is kept, and bookmarks survive a restart', async () => {
      const tab = (await list()).tabs[0];
      assert.deepEqual(await ui.evaluate(url => window.tagentBrowser.bookmarks.state(url), tab.url), { bookmarked: false, id: null });
      const added = await ui.evaluate(([url, title]) => window.tagentBrowser.bookmarks.toggle(url, title), [`${base}/two`, 'Data page /two']);
      assert.equal(added.bookmarked, true);
      assert.deepEqual((await ui.evaluate(() => window.tagentBrowser.bookmarks.bar())).map(item => item.title), ['Data page /two']);
      // Cmd+Shift+B: the flag goes to the settings file
      await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('toggleBookmarksBar').click());
      await until(() => ui.evaluate(() => window.tagentBrowser.chrome.state()), s => s.bookmarksBar === true, 'the bar to show');
      await until(async () => (fs.existsSync(path.join(userData, 'browser-settings.json')) ? JSON.parse(fs.readFileSync(path.join(userData, 'browser-settings.json'), 'utf8')).bookmarksBar : false), flag => flag === true, 'the setting file');
      assert.equal(JSON.parse(fs.readFileSync(path.join(userData, 'bookmarks.json'), 'utf8')).records.length, 1);
    });

    await t.test('the pages of the browser load in a tab, get the data groups only there, and a web page cannot reach them', async () => {
      const opened = await ui.evaluate(() => window.tagentBrowser.tabs.create('tagent-browser://history'));
      assert.ok(opened);
      const state = await until(list, s => s.tabs.length === 2 && s.tabs[1].url === 'tagent-browser://history/' && s.tabs[1].title === 'History', 'the History page');
      const keys = await inContents('tagent-browser://history/', 'Object.keys(window.tagentBrowser).sort().join(",")');
      assert.equal(keys, 'bookmarks,clearData,data,downloads,history,importChrome,settings');
      assert.equal(await inContents('tagent-browser://history/', '[typeof require, typeof process, typeof ipcRenderer].join(",")'), 'undefined,undefined,undefined');
      await until(() => inContents('tagent-browser://history/', 'document.querySelectorAll(".visit").length'), n => n >= 2, 'the visits drawn');
      // A web page has no bridge, and a link or script on it cannot open an internal page.
      assert.equal(await inContents(`${base}/two`, 'typeof window.tagentBrowser'), 'undefined');
      assert.equal(await ui.evaluate(id => window.tagentBrowser.tabs.navigate(id, 'tagent-browser://other'), state.tabs[0].id), null);
      await ui.evaluate(id => window.tagentBrowser.tabs.activate(id), state.tabs[0].id);
      await inContents(`${base}/two`, 'document.getElementById("internal").click()');
      await new Promise(resolve => setTimeout(resolve, 600));
      assert.equal((await list()).tabs[0].url, `${base}/two`, 'a click on a tagent-browser:// link in a web page goes nowhere');
      // The internal page is answered by the main process.
      assert.ok(Array.isArray(await inContents('tagent-browser://history/', 'window.tagentBrowser.bookmarks.bar()')));
      // The page's CSP (default-src 'none') lets it fetch nothing, not even from its own scheme.
      assert.equal(await inContents('tagent-browser://history/', 'fetch("tagent-browser://history/main.js").then(r => r.status).catch(() => "blocked")'), 'blocked');
    });

    await t.test('Settings (Cmd+,): the search engine takes effect at once for typed words, in every window', async () => {
      const page = 'tagent-browser://settings/';
      // No search leaves this Mac: the profile answers https itself.
      await app.evaluate(({ session }) => { session.fromPartition('persist:tagent-browser').protocol.handle('https', () => new Response('<!doctype html><title>Results</title>', { headers: { 'content-type': 'text/html' } })); });
      const settingsItem = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('settings').click());
      const settingsTabs = async () => (await list()).tabs.filter(tab => tab.url === page);
      await settingsItem();
      await until(settingsTabs, tabs => tabs.length === 1, 'the Settings page');
      await until(() => inContents(page, 'document.querySelectorAll(".engine").length'), n => n === 5, 'the engines drawn');
      await settingsItem();
      assert.equal((await settingsTabs()).length, 1, 'opening it again shows the open one');
      const marked = () => inContents(page, 'document.querySelector(".engine[aria-checked=true]")?.dataset.engine');
      assert.equal(await marked(), 'google');
      // A UI window and another page of the browser are not answered.
      assert.equal(await ui.evaluate(() => typeof window.tagentBrowser.settings), 'undefined');
      assert.equal(await inContents('tagent-browser://history/', 'window.tagentBrowser.settings.setSearch({ engine: "bing" }).then(() => "answered", () => "refused")'), 'refused');

      const typed = async words => {
        const tab = await ui.evaluate(() => window.tagentBrowser.tabs.create(''));
        const url = await ui.evaluate(([id, text]) => window.tagentBrowser.tabs.navigate(id, text), [tab.id, words]);
        await ui.evaluate(id => window.tagentBrowser.tabs.close(id), tab.id);
        return url;
      };
      assert.equal(await typed('two words'), 'https://www.google.com/search?q=two%20words');
      await inContents(page, 'document.querySelector(".engine[data-engine=baidu]").click()');
      await until(marked, id => id === 'baidu', 'Baidu to be marked');
      await until(async () => JSON.parse(fs.readFileSync(path.join(userData, 'browser-settings.json'), 'utf8')), file => file.search.engine === 'baidu', 'the file');
      assert.equal(await typed('a&b #1'), 'https://www.baidu.com/s?wd=a%26b%20%231');
      const refused = await inContents(page, 'window.tagentBrowser.settings.setSearch({ engine: "custom", customUrl: "https://%s/" })');
      assert.equal(refused.ok, false);
      assert.equal(refused.search.engine, 'baidu');
      await inContents(page, 'document.querySelector(".engine[data-engine=custom]").click()');
      await until(() => inContents(page, 'Boolean(document.querySelector("#customUrl"))'), Boolean, 'the address field');
      await inContents(page, `(() => { const field = document.querySelector('#customUrl'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'https://find.example/?w=%s'); field.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await inContents(page, 'document.querySelector("#saveCustom").click()');
      await until(() => inContents(page, 'document.querySelector("#customForm").textContent'), text => text.includes('Saved'), 'the address saved');
      assert.equal(await typed('x+y'), 'https://find.example/?w=x%2By');
      // The other window searches with the same engine.
      await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('newWindow').click());
      const uis = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter(c => c.getURL().endsWith('ui/dist/index.html')).map(c => c.id));
      const second = Math.max(...await until(uis, ids => ids.length === 2, 'the second window'));
      const inUi = code => app.evaluate(({ webContents }, [id, source]) => webContents.fromId(id).executeJavaScript(source), [second, code]);
      await until(() => inUi('typeof window.tagentBrowser'), type => type === 'object', 'its UI');
      assert.equal(await inUi('window.tagentBrowser.tabs.create("over there").then(tab => tab.url)'), 'https://find.example/?w=over%20there');
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().sort((a, b) => b.id - a.id)[0].close());
      await until(uis, ids => ids.length === 1, 'the second window to close');
      for (const tab of await settingsTabs()) await ui.evaluate(id => window.tagentBrowser.tabs.close(id), tab.id);
    });

    await t.test('a download is saved without a dialog, listed, shown on the Downloads page, and survives a restart', async () => {
      await ui.evaluate(id => window.tagentBrowser.tabs.activate(id), (await list()).tabs[0].id);
      await inContents(`${base}/two`, 'document.getElementById("dl").click()');
      const done = await until(() => ui.evaluate(() => window.tagentBrowser.downloads.list()), l => l.length === 1 && l[0].state === 'completed', 'the download to complete');
      assert.equal(done[0].filename, 'got.bin');
      assert.equal(fs.readFileSync(path.join(downloadsDir, 'got.bin'), 'utf8'), '0123456789');
      assert.equal(done[0].receivedBytes, 10);
      // a second one does not replace the first
      await inContents(`${base}/two`, 'document.getElementById("dl").click()');
      await until(() => ui.evaluate(() => window.tagentBrowser.downloads.list()), l => l.length === 2 && l.every(entry => entry.state === 'completed'), 'the second download');
      assert.ok(fs.existsSync(path.join(downloadsDir, 'got (1).bin')));
      await ui.evaluate(() => window.tagentBrowser.tabs.create('tagent-browser://downloads'));
      await until(() => inContents('tagent-browser://downloads/', 'document.querySelectorAll(".download").length'), n => n === 2, 'the Downloads page');
      // the Downloads menu item switches to that tab
      await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('downloads').click());
      // no navigation happened by the download
      assert.equal((await list()).tabs[0].url, `${base}/two`);
      await ui.evaluate(id => window.tagentBrowser.tabs.activate(id), (await list()).tabs[0].id);
    });

    await t.test('history, bookmarks and the downloads list come back after a restart; the bar stays', async () => {
      // close() quits the app and waits for its process to end: a second launch while it still runs would give way to it.
      await app.close();
      app = await launch();
      const ui2 = await uiWindow(app);
      const read = code => ui2.evaluate(code);
      await until(() => ui2.evaluate(() => window.tagentBrowser.tabs.list()), s => s.tabs.length >= 1, 'the session');
      assert.equal((await read(() => window.tagentBrowser.bookmarks.bar())).length, 1);
      assert.equal((await read(() => window.tagentBrowser.chrome.state())).bookmarksBar, true);
      assert.ok((await read(() => window.tagentBrowser.history.query({}))).entries.length >= 2);
      assert.equal((await read(() => window.tagentBrowser.downloads.list())).length, 2);
      // the search engine is still the custom one
      assert.equal(await read(() => window.tagentBrowser.tabs.create('after restart').then(tab => tab.url)), 'https://find.example/?w=after%20restart');
      // a visit can be removed and the history cleared
      assert.equal(await read(() => window.tagentBrowser.history.clear('all')) >= 2, true);
      assert.equal((await read(() => window.tagentBrowser.history.query({}))).entries.length, 0);
    });
  } finally {
    if (app) await app.close().catch(() => {});
    server.close();
  }
});

// A waiting update ("Asking to restart, with progress" in docs/design/browser-app-updates.md): the real app, a made-up update service that writes
// the real state file in a home of its own, and a made-up installed bundle. Nothing is built or installed.
test('T-Agent Browser update: the question, Later, progress, a failure, and the restart that brings the tabs back', { timeout: 180000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const { createUpdateLink, exchangeDir } = require('../services/browser-app-update-link');
  const { saveSettings, DEFAULTS } = require('../apps/browser/main/browser-settings');
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-app-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-home-'));
  const contents = path.join(home, 'Applications', 'T-Agent Browser.app', 'Contents');
  fs.mkdirSync(contents, { recursive: true });
  const install = hash => fs.writeFileSync(path.join(contents, 'Info.plist'), `<key>TAgentBrowserSourceHash</key>\n<string>${hash}</string>\n`);
  install('a1');
  // The made-up service: what the app asks is recorded, and the test says what it does.
  const asked = [];
  const listeners = new Set();
  let current = { state: 'ready', at: new Date().toISOString(), version: '9.9.9' };
  const set = next => { current = { at: new Date().toISOString(), version: '9.9.9', ...next }; for (const listener of listeners) listener({ ...current }); };
  const service = {
    state: () => ({ ...current }), sourceHash: () => 'b2', active: () => true,
    onChange: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    startUpdate: async () => { asked.push('install'); set({ state: 'installing', step: 'checking', percent: 0 }); return { ok: true }; },
    cancelUpdate: () => { asked.push('cancel'); return { ok: true }; },
    quitting: () => { asked.push('quitting'); return { ok: true }; },
  };
  const link = createUpdateLink({ autobuild: service, dir: exchangeDir({ env: { TA_BROWSER_APP_HOME: home } }) });
  link.start();
  let app;
  const launch = async startUrl => {
    app = await _electron.launch({
      executablePath: ELECTRON,
      args: [APP],
      env: { ...process.env, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_START_URL: startUrl, TA_BROWSER_APP_HOME: home, TAGENT_BROWSER_UPDATE_OPENER: '/usr/bin/true' },
      timeout: 60000,
    });
    return uiWindow(app);
  };
  const dialog = async view => {
    const page = await until(async () => app.windows().find(each => /\/ui\/dist\/update\.html$/.test(each.url())) || null, Boolean, 'the update dialog');
    await page.waitForSelector(`#update[data-view="${view}"]`);
    return page;
  };
  const dialogGone = () => until(async () => app.windows().filter(each => /update\.html$/.test(each.url()) && !each.isClosed()).length, count => count === 0, 'the dialog to close');
  try {
    let ui = await launch(`${base}/a.html`);

    await t.test('the dialog comes up once; Later leaves the toolbar button and the menu item', async () => {
      const page = await dialog('ask');
      assert.equal(await page.locator('#updateText').textContent(), 'Version 9.9.9 is ready. The browser restarts and your tabs come back.');
      assert.deepEqual(await page.locator('button').allTextContents(), ['Later', 'Restart and update']);
      await page.click('#later').catch(() => {});
      await dialogGone();
      await ui.waitForSelector('#updateButton');
      assert.equal(await ui.locator('#updateButton').getAttribute('aria-label'), 'Restart to update');
      assert.equal(await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('restartToUpdate').visible), true);
      set({ state: 'ready' });
      await new Promise(resolve => setTimeout(resolve, 2500));
      assert.equal(app.windows().filter(each => /update\.html$/.test(each.url()) && !each.isClosed()).length, 0, 'asked once');
    });

    await t.test('the progress view follows the published percentages; a failure shows its reason and nothing quits', async () => {
      await ui.click('#updateButton');
      let page = await dialog('ask');
      await page.click('#restart');
      page = await dialog('progress');
      await until(async () => asked.includes('install'), Boolean, 'the request');
      set({ state: 'installing', step: 'copying', percent: 40 });
      await until(() => page.locator('#updateStep').textContent(), text => text === 'Copying (40%)', 'the percentage');
      assert.equal(await page.locator('#updateBar').getAttribute('aria-valuenow'), '40');
      assert.deepEqual(await page.locator('button').allTextContents(), ['Cancel']);
      set({ state: 'ready', reason: 'codesign --verify failed: invalid signature' });
      page = await dialog('failed');
      assert.match(await page.locator('#updateReason').textContent(), /codesign --verify failed/);
      await page.click('#close').catch(() => {});
      await dialogGone();
      await ui.waitForSelector('#updateButton');
    });

    await t.test('once staged the app quits, and the next start restores the tabs and says it was updated', async () => {
      await ui.evaluate(async url => { await window.tagentBrowser.tabs.create(url); }, `${base}/b.html`);
      await ui.click('#updateButton');
      const page = await dialog('ask');
      await page.click('#restart');
      await dialog('progress');
      await until(async () => asked.filter(name => name === 'install').length, count => count === 2, 'the second request');
      const closed = app.waitForEvent('close', { timeout: 30000 });
      set({ state: 'installing', step: 'restarting', percent: 100 });
      await closed;
      app = null;
      await until(async () => asked.includes('quitting'), Boolean, 'the app to say it quits');
      assert.ok(fs.existsSync(path.join(userData, 'update-restart.json')), 'the restore flag');
      // The service's part: the new bundle is in place. The setting asks for a New Tab page; this one start restores all the same.
      install('b2');
      set({ state: 'updated' });
      saveSettings({ fs, dir: userData }, { ...DEFAULTS, startup: 'newtab' });
      ui = await launch('');
      await ui.waitForSelector('#updateNotice[data-ok="true"]');
      assert.equal(await ui.locator('#updateNotice').textContent(), 'Updated to 9.9.9');
      const state = await ui.evaluate(() => window.tagentBrowser.tabs.list());
      assert.deepEqual(state.tabs.map(tab => tab.url), [`${base}/a.html`, `${base}/b.html`]);
      assert.equal(await ui.locator('#updateButton').count(), 0);
      assert.ok(!fs.existsSync(path.join(userData, 'update-restart.json')), 'used once');
    });
  } finally {
    if (app) await app.close().catch(() => {});
    link.stop();
    server.close();
    for (const dir of [userData, home]) fs.rmSync(dir, { recursive: true, force: true });
  }
});
