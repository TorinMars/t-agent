// The toolbar and daily use of T-Agent Browser in the real app (headless, through Playwright's Electron launcher): completion and search
// suggestions against a local stand-in, the download folder, the save dialog and Open, the New Tab page, the language, Cmd+L, pinch zoom limits,
// Shift+click and the history menus. Never the internet, never the real Downloads folder, never a real dialog or an opened file.
// TA_BROWSER_SHOTS=<dir> saves screenshots there. macOS only, needs `cd apps/browser && npm install`; TA_SKIP_ELECTRON_BROWSER=1 skips it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { uiWindow } = require('./helpers/browser-app');

const APP = path.join(__dirname, '..', 'apps', 'browser');
const ELECTRON = path.join(APP, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
const SHOTS = process.env.TA_BROWSER_SHOTS || '';

function skipReason() {
  if (process.env.TA_SKIP_ELECTRON_BROWSER === '1') return 'TA_SKIP_ELECTRON_BROWSER=1';
  if (process.platform !== 'darwin') return 'macOS only';
  if (!fs.existsSync(ELECTRON)) return 'Electron is not installed (cd apps/browser && npm install)';
  return '';
}

const PAGES = {
  '/': '<!doctype html><title>Home page</title><p>home</p>',
  '/guide.html': '<!doctype html><title>Guide</title><p>guide</p>',
  '/links.html': '<!doctype html><title>Links</title><a id="go" href="/guide.html" style="position:fixed;left:0;top:0;width:200px;height:100px;display:block">guide</a>',
};
const asked = [];

function startServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/suggest') {
        const q = url.searchParams.get('q');
        asked.push({ q, cookie: req.headers.cookie || '' });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify([q, [`${q} forecast`, `${q} today`]]));
        return;
      }
      if (url.pathname === '/notes.txt' || url.pathname === '/run.sh') {
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${url.pathname.slice(1)}"` });
        res.end('echo hello\n');
        return;
      }
      const body = PAGES[url.pathname];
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
    try { value = await read(); if (ok(value)) return value; } catch (error) { value = error.message; } // a page that is reloading
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail(`timed out waiting for ${what}; last value: ${JSON.stringify(value)}`);
}

test('T-Agent Browser: the toolbar, the address bar, downloads, the New Tab page and the language', { timeout: 150000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  const host = `127.0.0.1:${server.address().port}`;
  const temp = prefix => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const userData = temp('ta-toolbar-profile-');
  const downloadDir = temp('ta-toolbar-dl-');
  const otherDir = temp('ta-toolbar-other-');
  fs.writeFileSync(path.join(userData, 'browser-settings.json'), JSON.stringify({ language: 'en', downloads: { folder: otherDir } }));
  let app;
  try {
    app = await _electron.launch({
      executablePath: ELECTRON, args: [APP], timeout: 60000,
      env: { ...process.env, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_START_URL: `${base}/`, TAGENT_BROWSER_SUGGEST_URL: `${base}/suggest?q=%s` },
    });
    // Nothing of a test run opens a file, a dialog or a native menu: they are recorded instead.
    await app.evaluate(({ app: electronApp, shell, dialog, Menu }, dir) => {
      electronApp.setPath('downloads', dir);
      globalThis.opened = [];
      shell.openPath = file => { globalThis.opened.push(file); return Promise.resolve(''); };
      shell.showItemInFolder = () => {};
      globalThis.saveAnswer = '';
      globalThis.asked = [];
      dialog.showSaveDialogSync = options => { globalThis.asked.push(options.defaultPath); return globalThis.saveAnswer; };
      globalThis.menus = [];
      Menu.prototype.popup = function popup() { globalThis.menus.push(this.items.map(item => item.label || item.type)); };
    }, downloadDir);
    const ui = await uiWindow(app);
    await ui.waitForSelector('#address');
    const list = () => ui.evaluate(() => window.tagentBrowser.tabs.list());
    const active = async () => { const state = await list(); return state.tabs.find(tab => tab.id === state.activeId); };
    const windowCount = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
    const inContents = (match, code) => app.evaluate(async ({ webContents }, [wanted, source]) => {
      const found = webContents.getAllWebContents().find(c => c.getURL().startsWith(wanted));
      return found ? found.executeJavaScript(source, true) : '__none__';
    }, [match, code]);
    const shotOfContents = async (match, name) => {
      if (!SHOTS) return;
      const data = await app.evaluate(async ({ webContents, BrowserWindow }, wanted) => {
        const found = webContents.getAllWebContents().find(c => c.getURL().startsWith(wanted));
        BrowserWindow.getAllWindows()[0].showInactive();
        await new Promise(resolve => setTimeout(resolve, 600));
        const image = await found.capturePage();
        BrowserWindow.getAllWindows()[0].hide();
        return image.toPNG().toString('base64');
      }, match);
      fs.writeFileSync(path.join(SHOTS, name), Buffer.from(data, 'base64'));
    };
    const openSettings = async () => {
      await ui.evaluate(() => window.tagentBrowser.tabs.create('tagent-browser://settings'));
      await until(() => inContents('tagent-browser://settings', 'document.querySelector("#askRow") ? 1 : 0'), value => value === 1, 'the Settings page');
    };
    const setting = async (key, value) => {
      const result = await inContents('tagent-browser://settings', `window.tagentBrowser.settings.set(${JSON.stringify(key)}, ${JSON.stringify(value)}).then(r => r.ok)`);
      assert.equal(result, true, `${key} = ${value}`);
    };
    // (A close finishes a moment after the call: the page is asked about unsaved changes first.)
    const closeActive = async () => {
      const { activeId } = await list();
      await ui.evaluate(id => window.tagentBrowser.tabs.close(id), activeId);
      await until(list, state => !state.tabs.some(tab => tab.id === activeId), 'the tab to close');
    };

    await until(active, tab => tab && tab.title === 'Home page', 'the start page');
    await ui.evaluate(([id, url]) => window.tagentBrowser.tabs.navigate(id, url), [(await active()).id, `${base}/guide.html`]);
    await until(active, tab => tab.title === 'Guide', 'the guide');

    await t.test('a new tab shows the New Tab page and stays an empty tab for everything else', async () => {
      await ui.evaluate(() => window.tagentBrowser.tabs.create(''));
      await until(() => inContents('tagent-browser://newtab', 'document.querySelector(".tile") ? 1 : 0'), value => value === 1, 'the tiles');
      const tab = await active();
      assert.deepEqual([tab.url, tab.title], ['about:blank', ''], 'the tab list, and so the agents, see an empty tab');
      assert.equal(await ui.inputValue('#address'), '');
      assert.equal(await ui.evaluate(() => document.activeElement.id), 'address');
      assert.deepEqual(await inContents('tagent-browser://newtab', 'Object.keys(window.tagentBrowser)'), ['newtab'], 'none of the data groups');
      assert.equal(await inContents('tagent-browser://newtab', 'document.querySelector(".tile").dataset.host'), host);
      await shotOfContents('tagent-browser://newtab', 'newtab.png');
      await inContents('tagent-browser://newtab', 'document.querySelector(".tileRemove").click()');
      await until(() => inContents('tagent-browser://newtab', 'document.querySelectorAll(".tile").length'), count => count === 0, 'the tile to go');
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(userData, 'browser-settings.json'), 'utf8')).newTab.hidden, [host]);
      await closeActive();
      await ui.waitForSelector('.tab[aria-selected="true"]'); // the tab that comes to the front is the selected one again
    });

    const field = ui.locator('#address');
    const fieldState = () => ui.evaluate(() => { const input = document.querySelector('#address'); return [input.value, input.value.slice(input.selectionStart, input.selectionEnd)]; });

    await t.test('typing completes the address, Backspace takes the completion away, Enter goes there', async () => {
      await field.click();
      await field.fill('');
      await field.pressSequentially('127.0');
      await until(fieldState, ([value]) => value === host, 'the completion');
      assert.equal((await fieldState())[1], host.slice(5));
      await ui.keyboard.press('Backspace');
      await new Promise(resolve => setTimeout(resolve, 400));
      assert.deepEqual(await fieldState(), ['127.0', '']);
      await ui.keyboard.type('.0');
      await until(fieldState, ([value]) => value === host, 'the completion again');
      await ui.keyboard.press('Enter');
      await until(active, tab => tab.url === `${base}/` && !tab.loading, 'the front page');
    });

    await t.test('nothing is completed or sent while an input method composes', async () => {
      await field.click();
      await field.fill('');
      const before = asked.length;
      await ui.evaluate(() => {
        const input = document.querySelector('#address');
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        set.call(input, '127.0');
        input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', isComposing: true }));
      });
      await new Promise(resolve => setTimeout(resolve, 600));
      assert.deepEqual(await fieldState(), ['127.0', '']);
      assert.equal(asked.length, before);
      await ui.evaluate(() => document.querySelector('#address').dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '127.0' })));
      await ui.keyboard.press('Escape');
      await ui.keyboard.press('Escape');
    });

    await t.test('the search engine suggests, without cookies; not for an address-like text, and not when the switch is off', async () => {
      await field.click();
      await field.fill('');
      await field.pressSequentially('weather');
      await ui.waitForSelector('.suggestion.search');
      assert.deepEqual(await ui.locator('.suggestion.search .suggestionTitle').allTextContents(), ['weather forecast', 'weather today']);
      assert.equal(await ui.evaluate(() => {
        const row = document.querySelector('.suggestion.search').getBoundingClientRect();
        return Boolean(document.elementFromPoint(row.x + 20, row.y + row.height / 2)?.closest('#suggestions'));
      }), true, 'the list is really on screen below the toolbar');
      assert.equal(asked.at(-1).q, 'weather');
      assert.equal(asked.at(-1).cookie, '');
      const count = asked.length;
      await field.fill(`${host}/guide`);
      await new Promise(resolve => setTimeout(resolve, 600));
      assert.equal(asked.length, count, 'an address with a path is not sent');
      await field.fill('');
      // completion and engine suggestions together, for the screenshot
      if (SHOTS) {
        await field.pressSequentially('12');
        await ui.waitForSelector('.suggestion.search');
        await ui.screenshot({ path: path.join(SHOTS, 'address-suggestions.png') });
      }
      await ui.keyboard.press('Escape');
      await ui.keyboard.press('Escape');
      await openSettings();
      await setting('searchSuggestions', false);
      await closeActive();
      const off = asked.length;
      await field.click();
      await field.fill('');
      await field.pressSequentially('rain');
      await new Promise(resolve => setTimeout(resolve, 600));
      assert.equal(asked.length, off);
      assert.equal(await ui.locator('.suggestion.search').count(), 0);
      await ui.keyboard.press('Escape');
    });

    await t.test('downloads: the chosen folder, the save dialog, Open for a text file and not for a script', async () => {
      const download = url => app.evaluate(({ BrowserWindow }, wanted) => { BrowserWindow.getAllWindows()[0].webContents.session.downloadURL(wanted); }, url);
      const profileDownload = url => inContents(base, `(() => { location.href = ${JSON.stringify(url)}; })()`);
      void download;
      await profileDownload(`${base}/notes.txt`);
      await until(() => fs.existsSync(path.join(otherDir, 'notes.txt')), Boolean, 'the file in the chosen folder');
      await ui.waitForSelector('#downloadButton[data-unseen="1"]');
      if (SHOTS) await ui.screenshot({ path: path.join(SHOTS, 'download-button.png') });
      await ui.click('#downloadButton');
      await until(() => app.evaluate(() => globalThis.menus.at(-1)), menu => menu && menu.includes('notes.txt') && menu.includes('Show all downloads'), 'the download menu');
      await ui.waitForSelector('#downloadButton[data-unseen="0"]');
      await openSettings();
      await setting('downloads.askEachTime', true);
      await closeActive();
      const chosen = path.join(downloadDir, 'picked.sh');
      await app.evaluate((_electron, file) => { globalThis.saveAnswer = file; }, chosen);
      await profileDownload(`${base}/run.sh`);
      await until(() => fs.existsSync(chosen), Boolean, 'the file where the dialog said');
      assert.deepEqual(await app.evaluate(() => globalThis.asked), [path.join(otherDir, 'run.sh')]);
      await ui.evaluate(() => window.tagentBrowser.tabs.create('tagent-browser://downloads'));
      await until(() => inContents('tagent-browser://downloads', 'document.querySelectorAll(".download[data-state=completed]").length'), count => count === 2, 'two finished downloads');
      const open = name => inContents('tagent-browser://downloads', `window.tagentBrowser.downloads.list().then(all => window.tagentBrowser.downloads.open(all.find(each => each.filename === ${JSON.stringify(name)}).id))`);
      assert.equal(await open('notes.txt'), true);
      assert.equal(await open('picked.sh'), false);
      assert.deepEqual(await app.evaluate(() => globalThis.opened), [path.join(otherDir, 'notes.txt')]);
      assert.equal(await inContents('tagent-browser://downloads', 'document.querySelectorAll(".act-open").length'), 1);
      await closeActive();
    });

    await t.test('pinch zoom is limited to 1x-3x on every page, Shift+click opens a window, Back has a history menu', async () => {
      await app.evaluate(({ webContents }) => {
        globalThis.limits = [];
        const proto = Object.getPrototypeOf(webContents.getAllWebContents()[0]);
        const real = proto.setVisualZoomLevelLimits;
        proto.setVisualZoomLevelLimits = function limit(min, max) { globalThis.limits.push([min, max]); return real.call(this, min, max); };
      });
      await ui.evaluate(url => window.tagentBrowser.tabs.create(url), `${base}/links.html`);
      await until(active, tab => tab.title === 'Links', 'the page with a link');
      await until(() => app.evaluate(() => globalThis.limits), limits => limits.length > 0, 'the zoom limits');
      assert.deepEqual(await app.evaluate(() => globalThis.limits[0]), [1, 3]);
      const before = await windowCount();
      const tabsBefore = (await list()).tabs.length;
      await app.evaluate(({ webContents }) => {
        const page = webContents.getAllWebContents().find(c => c.getURL().endsWith('/links.html'));
        const at = { x: 20, y: 20, button: 'left', clickCount: 1, modifiers: ['shift'] };
        page.sendInputEvent({ type: 'mouseDown', ...at });
        page.sendInputEvent({ type: 'mouseUp', ...at });
      });
      await until(windowCount, count => count === before + 1, 'a new window');
      assert.equal((await list()).tabs.length, tabsBefore, 'no tab for it here');
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().sort((a, b) => b.id - a.id)[0].close());
      const tab = await active();
      await ui.evaluate(([id, url]) => window.tagentBrowser.tabs.navigate(id, url), [tab.id, `${base}/guide.html`]);
      await until(active, each => each.title === 'Guide' && each.canGoBack, 'a history');
      await ui.click('#back', { button: 'right' });
      await until(() => app.evaluate(() => globalThis.menus.at(-1)), menu => menu && menu[0] === 'Links', 'the history menu');
    });

    await t.test('a two-finger swipe goes back', async () => {
      // A positive deltaX of an input event scrolls left, the way fingers moving right do.
      await app.evaluate(async ({ webContents }) => {
        const page = webContents.getAllWebContents().find(c => c.getURL().endsWith('/guide.html'));
        for (let n = 0; n < 8; n += 1) {
          page.sendInputEvent({ type: 'mouseWheel', x: 100, y: 100, deltaX: 60, deltaY: 0, hasPreciseScrollingDeltas: true, canScroll: true });
          await new Promise(resolve => setTimeout(resolve, 30));
        }
      });
      await until(active, each => each.title === 'Links', 'the page before');
      await ui.evaluate(id => window.tagentBrowser.tabs.forward(id), (await active()).id);
      await until(active, each => each.title === 'Guide', 'the guide again');
    });

    await t.test('Cmd+L focuses the address field while a page has the keyboard', async () => {
      await app.evaluate(({ webContents }) => webContents.getAllWebContents().find(c => c.getURL().endsWith('/guide.html')).focus());
      await ui.evaluate(() => document.activeElement.blur());
      const focused = await app.evaluate(({ BrowserWindow, Menu }) => {
        const ui = BrowserWindow.getAllWindows()[0].webContents;
        let asked = 0;
        const real = ui.focus.bind(ui);
        ui.focus = () => { asked += 1; real(); };
        Menu.getApplicationMenu().getMenuItemById('openLocation').click();
        ui.focus = real;
        return asked;
      });
      assert.equal(focused, 1, 'the UI page takes the keyboard');
      await until(() => ui.evaluate(() => document.activeElement.id), id => id === 'address', 'the address field');
    });

    await t.test('the language changes the UI and the menu bar at once', async () => {
      await openSettings();
      if (SHOTS) await shotOfContents('tagent-browser://settings', 'settings.png');
      const label = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('settings').label);
      assert.equal(await label(), 'Settings\u2026');
      await inContents('tagent-browser://settings', 'void window.tagentBrowser.settings.set("language", "zh")');
      await until(label, value => value === '\u8bbe\u7f6e\u2026', 'the Chinese menu');
      await until(() => ui.evaluate(() => document.querySelector('#address')?.placeholder), value => value === '\u641c\u7d22\u6216\u8f93\u5165\u7f51\u5740', 'the Chinese address field');
      await until(() => inContents('tagent-browser://settings', 'document.querySelector("#downloadsTitle")?.textContent'), value => value === '\u4e0b\u8f7d\u5185\u5bb9', 'the Chinese page');
      if (SHOTS) await shotOfContents('tagent-browser://settings', 'settings-zh.png');
    });
  } finally {
    if (app) await app.close().catch(() => {});
    server.close();
  }
});
