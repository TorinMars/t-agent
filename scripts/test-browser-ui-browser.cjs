// The chrome UI of T-Agent Browser (item 1.4, apps/browser/ui, bundled by scripts/build-browser-ui.js) in real Chromium with a fake
// window.tagentBrowser (the preload of the app, main/preload.js) that records every request and lets the test send events.
// Checks: the committed bundle is fresh; the tabs, the active one, select, close (button and middle click), new tab, reorder by dragging (move());
// the address field (shows the address, Enter navigates, Escape reverts, the lock states), Back / Forward / Reload / Stop, the zoom indicator (shown
// off 100%, reset on press), the bookmarks bar toggle with its hint and with bookmarks, a folder and Other bookmarks, the star, the address suggestions, the find bar (search, count, Escape), the extension
// buttons with a badge and their click, Cmd+Left, the Chinese texts, and no horizontal overflow. BROWSER_UI_SHOT=<file.png> saves a 1280x800 screenshot.
const { chromium } = require('playwright');
const path = require('node:path');
const assert = require('node:assert/strict');
const { stale } = require('./build-browser-ui.js');

const PAGE = `file://${path.resolve(__dirname, '..', 'apps', 'browser', 'ui', 'dist', 'index.html')}`;
const SHOT = process.env.BROWSER_UI_SHOT || '';

// The fake of window.tagentBrowser, installed before the page's scripts. The test reads window.__calls and calls window.__emit(group, name, payload).
function fakeBrowser({ bookmarks, lang, windowButtons = false }) {
  if (lang) { try { localStorage.setItem('ta-lang', lang); } catch { /* blocked */ } }
  const calls = [];
  const listeners = {};
  const on = group => (name, callback) => {
    (listeners[`${group}:${name}`] ||= new Set()).add(callback);
    return () => listeners[`${group}:${name}`].delete(callback);
  };
  window.__calls = calls;
  window.__emit = (group, name, payload) => (listeners[`${group}:${name}`] || []).forEach(callback => callback(payload));
  const tabs = [
    { id: 1, url: 'https://example.com/docs', title: 'Example Docs', loading: false, favicon: null, canGoBack: true, canGoForward: false },
    { id: 2, url: 'http://plain.test/', title: 'Plain site', loading: false, favicon: null, canGoBack: false, canGoForward: false },
    { id: 3, url: 'about:blank', title: '', loading: false, favicon: null, canGoBack: false, canGoForward: false },
    { id: 4, url: 'https://news.test/', title: 'News', loading: true, favicon: null, canGoBack: false, canGoForward: false },
  ];
  const rec = (name, result) => (...args) => { calls.push([name, ...args]); return Promise.resolve(typeof result === 'function' ? result(...args) : result); };
  let zoom = 125;
  let storePage = null;
  window.setStorePage = value => { storePage = value; };
  const api = {
    tabs: {
      create: rec('create', {}), close: rec('close', true), activate: rec('activate', true), navigate: rec('navigate', null), back: rec('back', true),
      forward: rec('forward', true), reload: rec('reload', true), stop: rec('stop', true), move: rec('move', (id, index) => index), detach: rec('detach', null),
      moveToWindow: rec('moveToWindow', false), reopenClosed: rec('reopenClosed', null), windows: rec('windows', []),
      list: () => Promise.resolve({ tabs, activeId: 1, windowId: 1 }),
      on: on('tabs'),
    },
    page: {
      find: rec('find', true), stopFind: rec('stopFind', true), zoom: () => Promise.resolve(zoom), resetZoom: () => { calls.push(['resetZoom']); zoom = 100; return Promise.resolve(100); },
      on: on('page'),
    },
    chrome: {
      state: () => Promise.resolve({ bookmarksBar: false, windowButtons }),
      setOverlay: rec('setOverlay', true),
      // The search engine's suggestions, the native menus and the download button.
      suggestEngine: rec('suggestEngine', []), addressMenu: rec('addressMenu', true), historyMenu: rec('historyMenu', 0),
      downloads: () => Promise.resolve({ visible: false, active: 0, percent: null, unseen: false }), downloadsMenu: rec('downloadsMenu', true), siteSettings: rec('siteSettings', false),
      // Item 1.5: the address suggestions; the fake answers only for text that contains "sugg".
      suggest: rec('suggest', text => (/sugg/i.test(text) ? [{ kind: 'bookmark', url: 'https://bm.test/one', title: 'Bookmarked one' }, { kind: 'history', url: 'https://hist.test/two', title: '' }] : [])),
    },
    data: { on: on('data') },
    extensions: {
      actions: () => Promise.resolve([{ id: 'abcdefgh', title: 'Test extension', icon: null, badge: '7', badgeColor: '#d32f2f' }]),
      actionClick: rec('actionClick', true), on: on('extensions'),
      // The Chrome Web Store button: only a store page has one.
      storePage: () => Promise.resolve(storePage), storeInstall: rec('storeInstall', { ok: true }),
    },
  };
  // The native menus and the sound icon: recorded only.
  api.menus = {
    setMuted: rec('setMuted', true), tab: rec('tabMenu', true), tabList: rec('tabList', true),
    bookmarkFolder: rec('bookmarkFolder', true), bookmarkOverflow: rec('bookmarkOverflow', true), bookmarkItem: rec('bookmarkItem', true),
  };
  // Item 1.5: the bookmarks group. `bookmarks` fills the bar; the star keeps a set of bookmarked addresses.
  const marked = new Set();
  const bar = bookmarks ? [{ id: 'b1', kind: 'bookmark', title: 'Docs', url: 'https://docs.test/' }, { id: 'f1', kind: 'folder', title: 'Work' }, { id: 'b2', kind: 'bookmark', title: 'Mail', url: 'https://mail.test/' }] : [];
  api.bookmarks = {
    restore: rec('restore', 1),
    bar: () => Promise.resolve(bar),
    state: url => { calls.push(['state', url]); return Promise.resolve({ bookmarked: marked.has(url), id: marked.has(url) ? 'x' : null }); },
    toggle: (url, title) => {
      calls.push(['toggle', url, title]);
      const was = marked.has(url);
      if (was) marked.delete(url); else marked.add(url);
      setTimeout(() => window.__emit('data', 'bookmarks', {}), 0);
      return Promise.resolve({ bookmarked: !was, removed: [], bookmark: null });
    },
  };
  window.tagentBrowser = api;
}

async function open(browser, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: SHOT ? 2 : 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.addInitScript(fakeBrowser, options);
  await page.goto(PAGE);
  await page.waitForSelector('.tab');
  return { page, context, errors };
}
const calls = page => page.evaluate(() => window.__calls.map(call => call.slice()));
const emit = (page, group, name, payload) => page.evaluate(([g, n, p]) => window.__emit(g, n, p), [group, name, payload]);
const called = async (page, name) => (await calls(page)).filter(call => call[0] === name);
const clear = page => page.evaluate(() => { window.__calls.length = 0; });

(async () => {
  const names = await stale();
  assert.deepEqual(names, [], `apps/browser/ui/dist is stale (${names.join(', ')}): run node scripts/build-browser-ui.js`);
  const browser = await chromium.launch();
  try {
    const { page, context, errors } = await open(browser);

    // The tabs.
    assert.deepEqual(await page.$$eval('.tab .title', nodes => nodes.map(node => node.textContent)), ['Example Docs', 'Plain site', 'New Tab', 'News']);
    assert.deepEqual(await page.$$eval('.tab', nodes => nodes.map(node => node.classList.contains('active'))), [true, false, false, false]);
    await page.click('.tab[data-tab-id="2"] .title');
    assert.deepEqual((await called(page, 'activate'))[0], ['activate', 2]);
    await emit(page, 'tabs', 'activated', { id: 2 });
    await page.waitForFunction(() => document.querySelector('.tab[data-tab-id="2"]').classList.contains('active'));
    await page.click('.tab[data-tab-id="3"] .close', { force: true });
    assert.deepEqual((await called(page, 'close'))[0], ['close', 3]);
    await page.dispatchEvent('.tab[data-tab-id="4"]', 'auxclick', { button: 1 });
    assert.deepEqual((await called(page, 'close'))[1], ['close', 4]);
    await page.click('#new');
    assert.deepEqual((await called(page, 'create'))[0], ['create', '']);
    await emit(page, 'tabs', 'created', { tab: { id: 9, url: 'about:blank', title: '', loading: false, favicon: null, canGoBack: false, canGoForward: false }, index: 4 });
    await page.waitForSelector('.tab[data-tab-id="9"]');
    await emit(page, 'tabs', 'title', { id: 9, title: 'Fresh' });
    await page.waitForFunction(() => document.querySelector('.tab[data-tab-id="9"] .title').textContent === 'Fresh');
    await emit(page, 'tabs', 'closed', { id: 9 });
    await page.waitForFunction(() => !document.querySelector('.tab[data-tab-id="9"]'));

    // Reordering: tab 1 dragged to the right half of tab 3 lands at index 2 (move(1, 2)).
    await clear(page);
    const box = await page.locator('.tab[data-tab-id="3"]').boundingBox();
    await page.locator('.tab[data-tab-id="1"]').dragTo(page.locator('.tab[data-tab-id="3"]'), { targetPosition: { x: box.width - 6, y: 12 } });
    assert.deepEqual((await called(page, 'move'))[0], ['move', 1, 2]);
    await emit(page, 'tabs', 'moved', { id: 1, index: 2 });
    await page.waitForFunction(() => [...document.querySelectorAll('.tab')].map(node => node.dataset.tabId).join() === '2,3,1,4');

    // Without the macOS traffic lights the strip has its normal padding; its empty space is the window's drag region, the tabs are not.
    const regions = () => page.evaluate(() => {
      const region = node => getComputedStyle(node).webkitAppRegion;
      const strip = document.getElementById('strip');
      return { left: getComputedStyle(strip).paddingLeft, strip: region(strip), tab: region(strip.querySelector('.tab')), button: region(document.getElementById('new')) };
    });
    assert.deepEqual(await regions(), { left: '8px', strip: 'drag', tab: 'no-drag', button: 'no-drag' });
    await emit(page, 'page', 'windowButtons', { visible: true });
    await page.waitForFunction(() => getComputedStyle(document.getElementById('strip')).paddingLeft === '80px');

    // While a tab is dragged the empty strip belongs to the page: a drop after the last tab moves it to the end, one on the room of the
    // traffic lights to the start, and neither is a tab dragged out. The drag region comes back afterwards.
    await clear(page);
    const during = page.evaluate(() => new Promise(resolve => document.addEventListener('dragover', () => resolve(getComputedStyle(document.getElementById('strip')).webkitAppRegion), { once: true })));
    const room = await page.locator('.dragRoom').boundingBox();
    assert.ok(room.width >= 40);
    await page.locator('.tab[data-tab-id="3"]').dragTo(page.locator('.dragRoom'), { targetPosition: { x: room.width - 10, y: 20 } });
    assert.equal(await during, 'no-drag');
    assert.deepEqual((await called(page, 'move'))[0], ['move', 3, 3]);
    await page.locator('.tab[data-tab-id="4"]').dragTo(page.locator('#strip'), { targetPosition: { x: 20, y: 20 } });
    assert.deepEqual((await called(page, 'move'))[1], ['move', 4, 0]);
    assert.equal((await called(page, 'detach')).length, 0);
    assert.equal((await regions()).strip, 'drag');
    // A tab that closes while it is dragged sends no dragend: the drag region still comes back.
    await page.dispatchEvent('.tab[data-tab-id="4"]', 'dragstart', { dataTransfer: await page.evaluateHandle(() => new DataTransfer()) });
    await page.waitForFunction(() => getComputedStyle(document.getElementById('strip')).webkitAppRegion === 'no-drag');
    await emit(page, 'tabs', 'closed', { id: 4 });
    await page.waitForFunction(() => getComputedStyle(document.getElementById('strip')).webkitAppRegion === 'drag');
    await emit(page, 'tabs', 'created', { tab: { id: 4, url: 'https://news.test/', title: 'News', loading: false, favicon: null, canGoBack: false, canGoForward: false }, index: 3 });
    // Many tabs in a narrow window: the tabs shrink, the New tab button and 40px of drag room stay in the window.
    await page.setViewportSize({ width: 480, height: 800 });
    const extra = Array.from({ length: 12 }, (_, i) => 20 + i);
    for (const id of extra) await emit(page, 'tabs', 'created', { tab: { id, url: 'about:blank', title: '', loading: false, favicon: null, canGoBack: false, canGoForward: false }, index: 99 });
    await page.waitForSelector('.tab[data-tab-id="31"]');
    const narrow = await page.evaluate(() => ({ room: document.querySelector('.dragRoom').getBoundingClientRect(), button: document.getElementById('new').getBoundingClientRect().right }));
    assert.ok(narrow.room.width >= 40 && narrow.room.right <= 480 && narrow.button <= narrow.room.left, JSON.stringify(narrow));
    for (const id of extra) await emit(page, 'tabs', 'closed', { id });
    await page.waitForFunction(() => document.querySelectorAll('.tab').length === 4);
    await page.setViewportSize({ width: 1280, height: 800 });
    await emit(page, 'page', 'windowButtons', { visible: false });

    // The address field of the tab in front (2: an http page), its lock, Enter and Escape.
    assert.equal(await page.inputValue('#address'), 'http://plain.test/');
    assert.equal(await page.getAttribute('.lock', 'data-lock'), 'insecure');
    await page.click('#address');
    await page.fill('#address', 'example.org');
    await page.press('#address', 'Enter');
    assert.deepEqual((await called(page, 'navigate'))[0], ['navigate', 2, 'example.org']);
    await page.click('#address');
    await page.fill('#address', 'typed but not sent');
    await page.press('#address', 'Escape');
    assert.equal(await page.inputValue('#address'), 'http://plain.test/');
    await emit(page, 'tabs', 'url', { id: 2, url: 'https://secure.test/', canGoBack: true, canGoForward: true });
    await page.waitForFunction(() => document.querySelector('.lock').dataset.lock === 'secure');
    assert.equal(await page.inputValue('#address'), 'https://secure.test/');
    assert.equal(await page.isDisabled('#back'), false);
    assert.equal(await page.isDisabled('#forward'), false);
    await page.click('#back'); await page.click('#forward'); await page.click('#reload');
    assert.deepEqual((await calls(page)).slice(-3).map(call => call.join(':')), ['back:2', 'forward:2', 'reload:2']);
    await emit(page, 'tabs', 'loading', { id: 2, loading: true });
    await page.waitForSelector('#stop');
    assert.equal(await page.$('#reload'), null);
    await page.click('#stop');
    assert.deepEqual((await called(page, 'stop'))[0], ['stop', 2]);
    await emit(page, 'tabs', 'loading', { id: 2, loading: false });
    await page.waitForSelector('#reload');

    // A blank tab in front: an empty field with the keyboard in it, and no lock.
    await emit(page, 'tabs', 'activated', { id: 3 });
    await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'address');
    assert.equal(await page.inputValue('#address'), '');
    assert.equal(await page.$('.lock'), null);
    await emit(page, 'tabs', 'activated', { id: 2 });

    // Cmd+Left outside a text field is Back; in the field it is not.
    await page.evaluate(() => document.activeElement.blur());
    await clear(page);
    await page.keyboard.press('Meta+ArrowLeft');
    assert.deepEqual((await called(page, 'back'))[0], ['back', 2]);
    await page.click('#address'); await clear(page);
    await page.keyboard.press('Meta+ArrowLeft');
    assert.equal((await called(page, 'back')).length, 0);
    await page.press('#address', 'Escape');

    // The zoom indicator: shown at 125 %, pressed it resets, hidden at 100 %.
    await emit(page, 'page', 'zoom', { percent: 125 });
    await page.waitForSelector('#zoom');
    assert.equal(await page.textContent('#zoom .zoomText'), '125%');
    await page.click('#zoom');
    assert.deepEqual((await called(page, 'resetZoom'))[0], ['resetZoom']);
    await emit(page, 'page', 'zoom', { percent: 100 });
    await page.waitForFunction(() => !document.querySelector('#zoom'));

    // The star: disabled on a blank page, filled when the page is bookmarked, and pressing it adds or removes the bookmark.
    await emit(page, 'tabs', 'activated', { id: 3 });
    await page.waitForFunction(() => document.getElementById('bookmark').disabled);
    await emit(page, 'tabs', 'activated', { id: 2 });
    await page.waitForFunction(() => !document.getElementById('bookmark').disabled);
    assert.equal(await page.getAttribute('#bookmark', 'aria-label'), 'Bookmark this page');
    await clear(page);
    await page.click('#bookmark');
    assert.deepEqual((await called(page, 'toggle'))[0], ['toggle', 'https://secure.test/', 'Plain site']);
    await page.waitForFunction(() => document.getElementById('bookmark').classList.contains('marked'));
    assert.equal(await page.getAttribute('#bookmark', 'aria-label'), 'Remove bookmark');
    await page.click('#bookmark');
    await page.waitForFunction(() => !document.getElementById('bookmark').classList.contains('marked'));

    // The suggestions: bookmarks and history under the field while typing; the page in front is hidden while the list is open; arrows and Enter pick.
    await page.click('#address');
    await clear(page);
    await page.fill('#address', 'sugg');
    await page.waitForSelector('#suggestions .suggestion');
    assert.deepEqual(await page.$$eval('#suggestions .suggestion .suggestionTitle', nodes => nodes.map(node => node.textContent)), ['Bookmarked one', 'https://hist.test/two']);
    assert.deepEqual(await page.$$eval('#suggestions .suggestion', nodes => nodes.map(node => node.classList.contains('bookmark') ? 'bookmark' : 'history')), ['bookmark', 'history']);
    assert.deepEqual((await called(page, 'setOverlay')).pop(), ['setOverlay', true]);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.waitForSelector('#suggestions .suggestion.highlight:nth-child(2)');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp'); // wraps to the last one
    await page.waitForSelector('#suggestions .suggestion.highlight:nth-child(2)');
    await page.keyboard.press('Enter');
    assert.deepEqual((await called(page, 'navigate')).pop(), ['navigate', 2, 'https://hist.test/two']);
    await page.waitForFunction(() => !document.getElementById('suggestions'));
    assert.deepEqual((await called(page, 'setOverlay')).pop(), ['setOverlay', false]);
    // Escape closes the list first, and a click on a row navigates.
    await page.click('#address');
    await page.fill('#address', 'sugg again');
    await page.waitForSelector('#suggestions .suggestion');
    await page.press('#address', 'Escape');
    await page.waitForFunction(() => !document.getElementById('suggestions'));
    assert.equal(await page.inputValue('#address'), 'sugg again', 'the first Escape only closes the list');
    await page.fill('#address', 'sugg click');
    await page.waitForSelector('#suggestions .suggestion');
    await page.click('#suggestions .suggestion >> nth=0');
    assert.deepEqual((await called(page, 'navigate')).pop(), ['navigate', 2, 'https://bm.test/one']);
    await page.waitForFunction(() => !document.getElementById('suggestions'));
    await clear(page);

    // The bookmarks bar: toggled by the menu's command, with the hint while it is empty.
    assert.equal(await page.$('#bookmarks'), null);
    await emit(page, 'page', 'bookmarksBar', { visible: true });
    await page.waitForSelector('#bookmarks .bookmarksHint');
    const bar = await page.locator('#bookmarks').boundingBox();
    assert.equal(bar.y, 80);
    assert.equal(bar.height, 32);
    await emit(page, 'page', 'bookmarksBar', { visible: false });
    await page.waitForFunction(() => !document.querySelector('#bookmarks'));

    // The find bar: shown by the menu, searches as the person types, shows the count, Escape closes it.
    assert.equal(await page.evaluate(() => document.getElementById('find').classList.contains('open')), false);
    await emit(page, 'page', 'openFind', { text: '', search: false });
    await page.waitForFunction(() => document.getElementById('find').classList.contains('open'));
    await page.fill('#findText', 'needle');
    assert.deepEqual((await called(page, 'find')).pop(), ['find', 'needle']);
    await emit(page, 'page', 'found', { matches: 3, active: 1 });
    await page.waitForFunction(() => document.getElementById('findCount').textContent === '1/3');
    await page.press('#findText', 'Enter');
    assert.deepEqual((await called(page, 'find')).pop(), ['find', 'needle', { forward: true, findNext: true }]);
    await page.press('#findText', 'Escape');
    assert.equal((await called(page, 'stopFind')).length, 1);
    await page.waitForFunction(() => !document.getElementById('find').classList.contains('open'));

    // The extension button with its badge.
    assert.equal(await page.$$eval('#actions button.action', nodes => nodes.length), 1);
    assert.equal(await page.textContent('#actions button.action .badge'), '7');
    assert.equal(await page.getAttribute('#actions button.action', 'title'), 'Test extension');
    await page.click('#actions button.action');
    const click = (await called(page, 'actionClick'))[0];
    assert.equal(click[1], 'abcdefgh');
    assert.ok(click[2].width > 0 && click[2].x > 600, 'the button is at the right of the toolbar');
    await emit(page, 'extensions', 'actions', {});

    // The button of a Chrome Web Store page, in the states the main process reports.
    assert.equal(await page.$('#storeInstall'), null);
    await page.evaluate(() => window.setStorePage({ state: 'add' }));
    await emit(page, 'extensions', 'changed', {});
    await page.waitForSelector('#storeInstall');
    assert.equal(await page.textContent('#storeInstall'), 'Add to browser');
    await page.click('#storeInstall');
    assert.equal((await called(page, 'storeInstall')).length, 1);
    await page.evaluate(() => window.setStorePage({ state: 'added' }));
    await emit(page, 'extensions', 'changed', {});
    await page.waitForSelector('#storeInstall[data-state="added"][disabled]');
    await page.evaluate(() => window.setStorePage(null));
    await emit(page, 'extensions', 'changed', {});
    await page.waitForSelector('#storeInstall', { state: 'detached' });

    // The layout: the UI is 80px tall and nothing scrolls sideways.
    const layout = await page.evaluate(() => ({ strip: document.getElementById('strip').getBoundingClientRect().height, toolbar: document.getElementById('toolbar').getBoundingClientRect().height, wide: document.documentElement.scrollWidth > innerWidth }));
    assert.deepEqual(layout, { strip: 40, toolbar: 40, wide: false });

    if (SHOT) {
      await emit(page, 'page', 'zoom', { percent: 150 });
      await emit(page, 'page', 'bookmarksBar', { visible: true });
      await page.waitForSelector('#bookmarks');
      await page.evaluate(() => { const body = document.createElement('div'); body.style.cssText = 'position:fixed;top:112px;left:0;right:0;bottom:0;background:#fff;color:#222;font:16px system-ui;padding:32px'; body.textContent = 'The page of the active tab is drawn here by the main process (a WebContentsView).'; document.body.append(body); });
      await page.screenshot({ path: SHOT });
    }
    await context.close();

    // The bookmarks of the bar (item 1.5): bookmarks open in the tab in front, a folder and "Other bookmarks" open the manager in a new tab.
    {
      const second = await open(browser, { bookmarks: true });
      await emit(second.page, 'page', 'bookmarksBar', { visible: true });
      await second.page.waitForSelector('#bookmarks .bookmark');
      assert.deepEqual(await second.page.$$eval('#bookmarks .bookmark', nodes => nodes.map(node => node.textContent)), ['Docs', 'Work', 'Mail']);
      await second.page.click('#bookmarks .bookmark >> nth=2');
      assert.deepEqual((await called(second.page, 'navigate'))[0], ['navigate', 1, 'https://mail.test/']);
      await second.page.click('#bookmarks .bookmark.folder');
      let menu = (await called(second.page, 'bookmarkFolder')).pop();
      assert.equal(menu[1], 'f1');
      assert.ok(Number.isInteger(menu[2].x) && Number.isInteger(menu[2].y), 'the point under the button');
      await second.page.click('#otherBookmarks');
      menu = (await called(second.page, 'bookmarkFolder')).pop();
      assert.equal(menu[1], 'other');
      // A right click asks for the item's menu (or the bar's), a right click on a tab for the tab's.
      await second.page.click('#bookmarks .bookmark >> nth=0', { button: 'right' });
      assert.equal((await called(second.page, 'bookmarkItem')).pop()[1], 'b1');
      await second.page.click('.tab[data-tab-id="2"]', { button: 'right' });
      assert.deepEqual((await called(second.page, 'tabMenu')).pop(), ['tabMenu', 2]);
      // A menu's Delete: the bar offers Undo, which restores.
      await emit(second.page, 'page', 'bookmarkDeleted', { ids: ['b1'], title: 'Docs' });
      await second.page.click('#undoDelete');
      assert.deepEqual((await called(second.page, 'restore')).pop(), ['restore', ['b1']]);
      await second.page.click('#bookmarks .bookmark >> nth=0', { button: 'middle' });
      assert.deepEqual((await called(second.page, 'create')).pop(), ['create', 'https://docs.test/']);
      assert.deepEqual(second.errors, []);
      await second.context.close();
    }

    // The Chinese UI: the texts of the controls come from the project's dictionary.
    {
      const zh = await open(browser, { lang: 'zh' });
      await zh.page.waitForFunction(() => document.getElementById('forward') && document.getElementById('forward').getAttribute('aria-label') === '\u524d\u8fdb');
      assert.equal(await zh.page.getAttribute('#address', 'placeholder'), '\u641c\u7d22\u6216\u8f93\u5165\u7f51\u5740');
      await zh.context.close();
    }
    assert.deepEqual(errors, []);
    console.log('browser UI ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
