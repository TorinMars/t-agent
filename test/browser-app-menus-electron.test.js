// The right click menus, pinned tabs, sound, many tabs and the bookmarks bar's menus of T-Agent Browser in the real app (hidden windows, a scratch
// profile and local pages). No native menu is popped: in a test run the app keeps the built menu in globalThis.__taMenus (main/popup-menu.js), and
// this test reads it and clicks its items. The clipboard is not written: its writeText is replaced in the main process.
//   TA_SKIP_ELECTRON_BROWSER=1 skips it; BROWSER_MENUS_SHOT=<folder> saves pictures of the window's own UI.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { uiWindow } = require('./helpers/browser-app');

const APP = path.join(__dirname, '..', 'apps', 'browser');
const ELECTRON = path.join(APP, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
const SHOTS = process.env.BROWSER_MENUS_SHOT || '';

function skipReason() {
  if (process.env.TA_SKIP_ELECTRON_BROWSER === '1') return 'TA_SKIP_ELECTRON_BROWSER=1';
  if (process.platform !== 'darwin') return 'macOS only';
  if (!fs.existsSync(ELECTRON)) return 'Electron is not installed (cd apps/browser && npm install)';
  return '';
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP8z4AdMOEQHzkSAEsPAQ+HZpx6AAAAAElFTkSuQmCC', 'base64');
const PAGES = {
  '/menu.html': `<!doctype html><title>Menu page</title><style>*{margin:0}a,img,p,input{display:block;position:absolute;left:20px;width:200px;height:30px}</style>
    <a id="link" href="/other.html" style="top:20px">a link</a><img id="img" src="/pic.png" style="top:80px;height:60px"><p id="text" style="top:160px">some selected words</p>
    <input id="field" value="hello" style="top:220px">`,
  '/other.html': '<!doctype html><title>Other page</title><p>other</p>',
  '/second.html': '<!doctype html><title>Second page</title><p>second</p>',
  '/search.html': '<!doctype html><title>Search page</title>',
  '/tone.html': `<!doctype html><title>Tone page</title><script>const c = new AudioContext(); const o = c.createOscillator(); const g = c.createGain(); g.gain.value = 0.002; o.connect(g).connect(c.destination); o.start(); c.resume();</script>`,
};

function startServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const name = req.url.split('?')[0];
      if (name === '/pic.png') { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG); return; }
      const body = PAGES[name];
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

test('T-Agent Browser menus: the page, the tabs, pinned tabs, sound, many tabs and the bookmarks bar', { timeout: 240000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-menus-'));
  const downloads = path.join(userData, 'saved');
  fs.mkdirSync(downloads);
  fs.writeFileSync(path.join(userData, 'browser-settings.json'), JSON.stringify({ search: { engine: 'custom', customUrl: `${base}/search.html?q=%s` } }));
  let app = null;
  let ui = null;
  const launch = async startUrl => {
    app = await _electron.launch({
      executablePath: ELECTRON, args: [APP], timeout: 60000,
      env: { ...process.env, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_START_URL: startUrl },
    });
    ui = await uiWindow(app);
    await app.evaluate(({ app: electronApp, clipboard }, folder) => {
      electronApp.setPath('downloads', folder);
      clipboard.writeText = value => { globalThis.__copied = value; };
    }, downloads);
  };
  const list = () => ui.evaluate(() => window.tagentBrowser.tabs.list());
  const tabOf = async url => (await list()).tabs.find(each => each.url === url);
  const menus = () => app.evaluate(() => (globalThis.__taMenus || []).map(menu => ({ kind: menu.kind, labels: menu.items.map(item => item.label || '-') })));
  const forget = () => app.evaluate(() => { globalThis.__taMenus = []; });
  const lastMenu = async kind => (await until(menus, all => all.length && all.at(-1).kind === kind, `a ${kind} menu`)).at(-1);
  // Clicks an item of the newest menu; `path` goes into sub-menus.
  const choose = (...labels) => app.evaluate(async (_electron, names) => {
    let items = globalThis.__taMenus.at(-1).items;
    for (const name of names.slice(0, -1)) items = items.find(item => item.label === name).submenu;
    const found = items.find(item => item.label === names.at(-1));
    if (!found) throw new Error(`no item ${names.at(-1)} in ${items.map(item => item.label)}`);
    found.click(null, null, {});
  }, labels);
  // A real right click in a tab's page, at the middle of an element (or the given point).
  const rightClick = async (url, selector, point = null) => {
    await app.evaluate(async ({ webContents }, [wanted, css, at]) => {
      const contents = webContents.getAllWebContents().find(each => each.getURL() === wanted);
      const spot = at || await contents.executeJavaScript(`(() => { const box = document.querySelector(${JSON.stringify(css)}).getBoundingClientRect(); return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) }; })()`);
      contents.focus();
      for (const type of ['mouseDown', 'mouseUp']) contents.sendInputEvent({ type, x: spot.x, y: spot.y, button: 'right', clickCount: 1 });
    }, [url, selector, point]);
  };
  const inPage = (url, code) => app.evaluate(({ webContents }, [wanted, source]) => webContents.getAllWebContents().find(each => each.getURL() === wanted).executeJavaScript(source, true), [url, code]);
  const shot = async name => { if (SHOTS) await ui.screenshot({ path: path.join(SHOTS, name), clip: { x: 0, y: 0, width: 1200, height: 112 } }); };
  const closeExcept = async keep => {
    for (const each of (await list()).tabs) if (each.id !== keep) await ui.evaluate(id => window.tagentBrowser.tabs.close(id), each.id);
    await until(list, state => state.tabs.length === 1, 'one tab');
  };

  try {
    await launch(`${base}/menu.html`);
    const page = `${base}/menu.html`;
    await until(list, state => state.tabs[0]?.title === 'Menu page' && !state.tabs[0].loading, 'the page');
    const first = (await list()).tabs[0].id;

    await t.test('the page menu: the page itself, a link, an image, a selection and a field', async () => {
      await forget();
      await rightClick(page, 'body', { x: 500, y: 400 });
      assert.deepEqual((await lastMenu('page')).labels, ['Back', 'Forward', 'Reload', '-', 'Save Page As\u2026', 'Print\u2026', 'View Page Source', '-', 'Inspect']);

      await forget();
      await rightClick(page, '#link');
      assert.deepEqual((await lastMenu('page')).labels, ['Open Link in New Tab', 'Open Link in New Window', 'Copy Link Address', 'Save Link As\u2026', '-', 'Inspect']);
      await choose('Copy Link Address');
      assert.equal(await app.evaluate(() => globalThis.__copied), `${base}/other.html`);
      await choose('Open Link in New Tab');
      const state = await until(list, each => each.tabs.length === 2 && each.tabs[1].url === `${base}/other.html`, 'the link in a new tab');
      assert.equal(state.activeId, first, 'in the background');

      await forget();
      await rightClick(page, '#img');
      assert.deepEqual((await lastMenu('page')).labels, ['Open Image in New Tab', 'Save Image As\u2026', 'Copy Image', 'Copy Image Address', '-', 'Inspect']);
      await choose('Save Image As\u2026');
      await until(async () => fs.existsSync(path.join(downloads, 'pic.png')) && fs.statSync(path.join(downloads, 'pic.png')).size, size => size === PNG.length, 'the saved picture');

      await forget();
      await inPage(page, "const range = document.createRange(); range.selectNodeContents(document.getElementById('text')); getSelection().removeAllRanges(); getSelection().addRange(range); 1");
      await rightClick(page, '#text');
      const selected = await lastMenu('page');
      assert.deepEqual(selected.labels, ['Copy', 'Search for \u201csome selected words\u201d', 'Look Up \u201csome selected words\u201d', '-', 'Inspect']);
      await choose('Search for \u201csome selected words\u201d');
      await until(list, each => each.tabs.some(tab => tab.url === `${base}/search.html?q=some%20selected%20words`), 'the search tab');
      await ui.evaluate(id => window.tagentBrowser.tabs.activate(id), first);

      await forget();
      await inPage(page, "getSelection().removeAllRanges(); 1");
      await rightClick(page, '#field');
      const field = await lastMenu('page');
      assert.ok(['Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Paste and Match Style', 'Select All', 'Inspect'].every(label => field.labels.includes(label)), field.labels.join());
      await closeExcept(first);
    });

    await t.test('View Page Source opens a view-source tab; an address typed or set by the page does not', async () => {
      await forget();
      await rightClick(page, 'body', { x: 500, y: 400 });
      await lastMenu('page');
      await choose('View Page Source');
      const state = await until(list, each => each.tabs.some(tab => tab.url === `view-source:${page}`), 'the source tab');
      assert.equal(await ui.evaluate(([id, url]) => window.tagentBrowser.tabs.navigate(id, url), [first, `view-source:${page}`]), null);
      assert.equal(await ui.evaluate(url => window.tagentBrowser.tabs.create(url), `view-source:${page}`), null);
      assert.equal(state.tabs.length, 2);
      await closeExcept(first);
    });

    await t.test('pin, unpin and duplicate from the tab menu; Close Other Tabs keeps the pinned', async () => {
      await ui.evaluate(([id, url]) => window.tagentBrowser.tabs.navigate(id, url), [first, `${base}/second.html`]);
      await until(list, state => state.tabs[0].title === 'Second page' && state.tabs[0].canGoBack, 'two pages in the history');
      await ui.evaluate(url => window.tagentBrowser.tabs.create(url), `${base}/other.html`);
      const third = await ui.evaluate(url => window.tagentBrowser.tabs.create(url), `${base}/menu.html`);
      await until(list, state => state.tabs.length === 3, 'three tabs');
      await forget();
      await ui.click(`.tab[data-tab-id="${third.id}"]`, { button: 'right' });
      assert.deepEqual((await lastMenu('tab')).labels, ['New Tab to the Right', '-', 'Reload', 'Duplicate', 'Pin', 'Mute Tab', 'Move Tab to New Window', '-', 'Close', 'Close Other Tabs', 'Close Tabs to the Right', '-', 'Reopen Closed Tab']);
      await choose('Pin');
      await until(list, state => state.tabs[0].id === third.id && state.tabs[0].pinned, 'the pinned tab first');
      await ui.waitForSelector(`.tab.pinned[data-tab-id="${third.id}"]`);
      assert.equal(await ui.$(`.tab[data-tab-id="${third.id}"] .close`), null, 'no close button');

      await forget();
      await ui.evaluate(id => window.tagentBrowser.menus.tab(id), first);
      await lastMenu('tab');
      await choose('Duplicate');
      const state = await until(list, each => each.tabs.length === 4, 'the copy');
      const at = state.tabs.findIndex(tab => tab.id === first);
      const copy = state.tabs[at + 1];
      await until(list, each => each.tabs[at + 1].url === `${base}/second.html` && each.tabs[at + 1].canGoBack, 'the copy with the same back list');
      await ui.evaluate(id => window.tagentBrowser.tabs.back(id), copy.id);
      await until(list, each => each.tabs[at + 1].url === `${base}/menu.html`, 'Back in the copy');

      await forget();
      await ui.evaluate(id => window.tagentBrowser.menus.tab(id), first);
      await lastMenu('tab');
      await choose('Close Other Tabs');
      const left = await until(list, each => each.tabs.length === 2, 'the pinned tab and the chosen one');
      assert.deepEqual(left.tabs.map(tab => tab.id), [third.id, first]);
    });

    await t.test('a tab that plays sound shows a speaker; a click mutes it', async () => {
      const tone = await ui.evaluate(url => window.tagentBrowser.tabs.create(url), `${base}/tone.html`);
      await until(list, state => state.tabs.find(tab => tab.id === tone.id)?.audible === true, 'the sound', 20000);
      await ui.click(`.tab[data-tab-id="${tone.id}"] .sound`);
      await until(list, state => state.tabs.find(tab => tab.id === tone.id)?.muted === true, 'muted');
      assert.equal(await app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find(each => each.getURL() === url).isAudioMuted(), `${base}/tone.html`), true);
      await ui.waitForSelector(`.tab[data-tab-id="${tone.id}"] .sound[data-state="muted"]`);
      // For the picture: a second pinned tab, and one more that plays.
      const second = await ui.evaluate(url => window.tagentBrowser.tabs.create(url), `${base}/tone.html?again`);
      await until(list, state => state.tabs.find(tab => tab.id === second.id)?.audible === true, 'the second sound', 20000);
      await forget();
      await ui.evaluate(id => window.tagentBrowser.menus.tab(id), first);
      await lastMenu('tab');
      await choose('Pin');
      await ui.waitForSelector(`.tab.pinned[data-tab-id="${first}"]`);
      await ui.evaluate(id => window.tagentBrowser.tabs.activate(id), second.id);
      await new Promise(resolve => setTimeout(resolve, 500));
      await shot('tabs-pinned-audio.png');
      await ui.click(`.tab[data-tab-id="${tone.id}"] .sound`);
      await until(list, state => state.tabs.find(tab => tab.id === tone.id)?.muted === false, 'unmuted');
      await ui.evaluate(id => window.tagentBrowser.tabs.close(id), tone.id);
      await ui.evaluate(id => window.tagentBrowser.tabs.close(id), second.id);
      await until(list, state => !state.tabs.some(tab => tab.id === tone.id || tab.id === second.id), 'both tabs to close');
    });

    await t.test('sixty tabs scroll, the one in front stays in view, and the list button lists them', async () => {
      assert.equal(await ui.$('#tabList'), null);
      for (let n = 0; n < 60; n += 1) await ui.evaluate(() => window.tagentBrowser.tabs.create(''));
      const state = await until(list, each => each.tabs.length >= 62, 'sixty tabs');
      await ui.waitForSelector('#tabList');
      const inView = () => ui.evaluate(() => {
        const box = document.getElementById('tabScroller').getBoundingClientRect();
        const active = document.querySelector('.tab.active').getBoundingClientRect();
        return { left: active.left >= box.left - 1, right: active.right <= box.right + 1, scrolls: document.getElementById('tabScroller').scrollWidth > box.width, list: document.getElementById('tabList').getBoundingClientRect().right <= window.innerWidth };
      });
      await until(inView, v => v.left && v.right && v.scrolls && v.list, 'the last tab in view');
      await shot('tabs-many.png');
      const firstUnpinned = state.tabs.find(tab => !tab.pinned);
      await ui.evaluate(id => window.tagentBrowser.tabs.activate(id), firstUnpinned.id);
      await until(inView, v => v.left && v.right, 'the first tab brought into view');
      await forget();
      await ui.click('#tabList');
      const menu = await lastMenu('tabList');
      assert.equal(menu.labels.length, state.tabs.length);
      await app.evaluate(() => globalThis.__taMenus.at(-1).items.at(-1).click(null, null, {}));
      await until(list, each => each.activeId === state.tabs.at(-1).id, 'the jump to the last tab');
      await closeExcept(state.tabs.find(tab => tab.id === first).id);
    });

    await t.test('the bookmarks bar: a folder menu, the overflow menu, the right click menu and Undo', async () => {
      await ui.evaluate(async url => {
        const folder = await window.tagentBrowser.bookmarks.addFolder({ title: 'Work', parentId: 'bar' });
        await window.tagentBrowser.bookmarks.add({ title: 'Inside', url: `${url}/other.html`, parentId: folder.id });
        for (let n = 1; n <= 14; n += 1) await window.tagentBrowser.bookmarks.add({ title: `Bookmark number ${n}`, url: `${url}/second.html?${n}`, parentId: 'bar' });
      }, base);
      await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('toggleBookmarksBar').click());
      await ui.waitForSelector('.bookmark.folder');
      await ui.waitForSelector('#moreBookmarks');
      await shot('bookmarks-bar.png');
      await forget();
      await ui.click('.bookmark.folder');
      assert.deepEqual((await lastMenu('bookmarkFolder')).labels, ['Open All (1)', '-', 'Inside']);
      await choose('Inside');
      await until(list, state => state.tabs.find(tab => tab.id === state.activeId).url === `${base}/other.html`, 'the bookmark in the tab in front');
      await choose('Open All (1)');
      await until(list, state => state.tabs.length === 2, 'Open All');
      await forget();
      await ui.click('#moreBookmarks');
      assert.ok((await lastMenu('bookmarkOverflow')).labels.includes('Bookmark number 14'));
      await forget();
      await ui.click('.bookmark:has-text("Bookmark number 1")', { button: 'right' });
      assert.deepEqual((await lastMenu('bookmarkItem')).labels, ['Open in New Tab', 'Open in New Window', '-', 'Edit\u2026', 'Delete', '-', 'Add Page\u2026', 'Add Folder\u2026', '-', 'Show Bookmarks Bar']);
      await choose('Delete');
      await ui.waitForSelector('#undoDelete');
      const count = () => ui.evaluate(async () => (await window.tagentBrowser.bookmarks.bar()).length);
      await until(count, n => n === 14, 'the deletion');
      await ui.click('#undoDelete');
      await until(count, n => n === 15, 'the undo');
      await forget();
      await ui.click('.bookmark:has-text("Bookmark number 2")', { button: 'right' });
      await lastMenu('bookmarkItem');
      await choose('Edit\u2026');
      const manager = await until(list, state => state.tabs.some(tab => /^tagent-browser:\/\/bookmarks\/\?folder=bar&edit=/.test(tab.url)), 'the manager at the bookmark');
      const url = manager.tabs.find(tab => tab.url.includes('&edit=')).url;
      await until(() => inPage(url, "document.querySelector('#editTitle')?.value || ''").catch(() => ''), value => value === 'Bookmark number 2', 'its dialog');
      await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('toggleBookmarksBar').click());
      await closeExcept(first);
    });

    await t.test('the menu bar: Duplicate, Pin and the closed tabs; pins come back after a restart', async () => {
      const click = id => app.evaluate(({ Menu }, name) => Menu.getApplicationMenu().getMenuItemById(name).click(), id);
      await click('duplicateTab');
      await until(list, state => state.tabs.length === 2, 'the menu bar copy');
      await until(() => app.evaluate(({ Menu }) => Boolean(Menu.getApplicationMenu().getMenuItemById('closedTab0'))), Boolean, 'the closed tabs in History');
      const state = await list();
      assert.ok(state.tabs.every(tab => tab.pinned), 'the copy of a pinned tab is pinned');
      await click('pinTab');
      await until(list, each => each.tabs.filter(tab => tab.pinned).length === 1, 'unpinned by the menu bar');
      await app.close();
      await launch('');
      const restored = await until(list, each => each.tabs.length === 2, 'the session');
      assert.deepEqual(restored.tabs.map(tab => tab.pinned), [true, false]);
    });
  } finally {
    if (app) await app.close().catch(() => {});
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
