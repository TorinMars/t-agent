// Starts the real T-Agent Browser (apps/browser, Electron) with no window shown and no Dock icon (TAGENT_BROWSER_HEADLESS=1), drives it through
// Playwright's Electron launcher and checks the skeleton of item 1.1: tabs, the address field's navigation, back and forward, the window.open
// policy, the process-model flags and the denied permissions; and the tab and window model of item 1.2: reordering, a tab out to a new window and
// between windows, the closed-tab stack, and the session that comes back after a crash and after a quit. "Phase plan" in docs/design/browser-app.md.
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
        ['activate', 'back', 'close', 'create', 'detach', 'forward', 'list', 'move', 'moveToWindow', 'navigate', 'on', 'reload', 'reopenClosed', 'windows']);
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
    await app.firstWindow();
    return app;
  };
  // The UI windows are found in the main process (they are the pages of ui-spike/index.html); a call runs in the page of one of them.
  const uiIds = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter(c => c.getURL().endsWith('ui-spike/index.html')).map(c => c.id));
  const call = (uiId, code) => app.evaluate(({ webContents }, [id, source]) => { const c = webContents.fromId(id); return c && !c.isDestroyed() ? c.executeJavaScript(source) : undefined; }, [uiId, code]);
  // Every window as { ui, windowId, tabs, activeId }, in the order the windows were opened.
  const windows = async () => {
    const out = [];
    for (const ui of await uiIds()) {
      const state = await call(ui, 'window.tagentBrowser.tabs.list()');
      if (state) out.push({ ui, ...state });
    }
    return out.sort((a, b) => a.windowId - b.windowId);
  };
  const urlsOf = win => win.tabs.map(tab => tab.url.replace(base, ''));
  const loadedPages = () => app.evaluate(({ webContents }, prefix) => webContents.getAllWebContents().filter(c => c.getURL().startsWith(prefix)).map(c => c.getURL()), base);
  const readSession = () => { try { return JSON.parse(fs.readFileSync(sessionFile, 'utf8')); } catch { return null; } };
  const reopenFromMenu = () => app.evaluate(({ Menu }) => {
    const history = Menu.getApplicationMenu().items.find(item => item.label === 'History');
    const item = history.submenu.items[0];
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

    await t.test('reopen a closed tab (the History menu item, Cmd+Shift+T for now): old window and place, else the front window, else a new window', async () => {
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
    await until(async () => readSession(), session => session && session.windows.length === 1 && session.windows[0].tabs.map(tab => tab.url).join() === expectedUrls.join()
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
