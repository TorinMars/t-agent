// The browser's own pages of T-Agent Browser (item 1.5): tagent-browser://downloads, history, bookmarks and settings (apps/browser/ui/internal-entry.jsx, built into
// apps/browser/ui/dist/internal.js) in real Chromium with a fake window.tagentBrowser (the internal preload of the app, main/internal-preload.js) that
// keeps a small in-memory copy of the data and records every request. The page picks itself by the host name of its address; the test serves the built
// files from http://downloads/, http://history/ and http://bookmarks/ (page.route) without the CSP tag, which only allows the tagent-browser: scheme.
// Checks: downloads (states, status lines, buttons per state, progress bars, filter, clear finished, events), history (day groups, search, paging,
// remove, the clear dialog with its range), settings (the search engine rows, the custom address and its refusal), bookmarks (folders, ?folder=, search, add, edit, move to a folder, delete with Undo), the CSP of the page,
// the Chinese texts, no console errors. BROWSER_PAGES_SHOT=<dir> saves a screenshot of each page there.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { stale } = require('./build-browser-ui.js');

const DIST = path.resolve(__dirname, '..', 'apps', 'browser', 'ui', 'dist');
const SHOT_DIR = process.env.BROWSER_PAGES_SHOT || '';

function fakeBrowser({ lang, noDiagnostics }) {
  if (lang) { try { localStorage.setItem('ta-lang', lang); } catch { /* blocked */ } }
  const calls = [];
  const listeners = {};
  window.__calls = calls;
  window.__emit = name => (listeners[name] || []).forEach(callback => callback({}));
  const on = (name, callback) => { (listeners[name] ||= new Set()).add(callback); return () => listeners[name].delete(callback); };
  const rec = (name, run) => (...args) => { calls.push([name, ...args]); return Promise.resolve(run ? run(...args) : true); };
  const clone = value => JSON.parse(JSON.stringify(value));

  // downloads
  const hour = 3600 * 1000;
  window.__downloads = [
    { id: 'd1', url: 'https://files.test/big.iso', filename: 'big.iso', path: '/d/big.iso', mime: '', totalBytes: 2_000_000_000, receivedBytes: 800_000_000, state: 'progressing', startTime: 5, endTime: 0, missing: false },
    { id: 'd2', url: 'https://files.test/paused.zip', filename: 'paused.zip', path: '/d/paused.zip', mime: '', totalBytes: 50_000, receivedBytes: 12_500, state: 'paused', startTime: 4, endTime: 0, missing: false },
    { id: 'd3', url: 'https://www.docs.test/report.pdf', filename: 'report.pdf', path: '/d/report.pdf', mime: '', totalBytes: 1_536_000, receivedBytes: 1_536_000, state: 'completed', startTime: 3, endTime: 4, missing: false },
    { id: 'd4', url: 'https://docs.test/old.pdf', filename: 'old.pdf', path: '/d/old.pdf', mime: '', totalBytes: 900, receivedBytes: 900, state: 'completed', startTime: 2, endTime: 3, missing: true },
    { id: 'd5', url: 'https://files.test/stopped.bin', filename: 'stopped.bin', path: '/d/stopped.bin', mime: '', totalBytes: 0, receivedBytes: 0, state: 'cancelled', startTime: 1, endTime: 2, missing: false },
    { id: 'd6', url: 'https://files.test/broken.bin', filename: 'broken.bin', path: '/d/broken.bin', mime: '', totalBytes: 100, receivedBytes: 10, state: 'interrupted', startTime: 0, endTime: 1, missing: false },
  ];
  // history: 3 days, 130 visits so the second page exists
  const visits = [];
  const day = 24 * hour;
  // The first three visits are today (just after midnight, so the test is stable at any hour), the next two yesterday, the rest three days ago.
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  const base = midnight.getTime();
  for (let i = 0; i < 130; i += 1) visits.push({ id: 1000 - i, time: i < 3 ? base + (3 - i) * 60000 : i < 5 ? base - 12 * hour - i * 60000 : base - 3 * day - i * 60000, url: `https://site${i}.test/page`, title: i % 2 ? `Title ${i}` : '' });
  window.__visits = visits;
  // bookmarks
  let seq = 0;
  const records = [
    { id: 'a', kind: 'bookmark', parentId: 'bar', position: 1, title: 'Alpha', url: 'https://alpha.test/' },
    { id: 'w', kind: 'folder', parentId: 'bar', position: 2, title: 'Work' },
    { id: 'b', kind: 'bookmark', parentId: 'w', position: 1, title: 'Beta', url: 'https://beta.test/' },
    { id: 'o', kind: 'bookmark', parentId: 'other', position: 1, title: 'Omega', url: 'https://omega.test/' },
  ];
  window.__records = records;
  const children = parentId => records.filter(record => record.parentId === parentId && !record.deleted).sort((x, y) => x.position - y.position);
  const build = parentId => children(parentId).map(record => (record.kind === 'folder' ? { ...record, children: build(record.id) } : { ...record }));
  const tree = () => [{ id: 'bar', kind: 'folder', title: 'Bookmarks bar', root: true, children: build('bar') }, { id: 'other', kind: 'folder', title: 'Other bookmarks', root: true, children: build('other') }];
  const touch = () => setTimeout(() => window.__emit('bookmarks'), 0);

  window.tagentBrowser = {
    data: { on },
    clearData: rec('clearData', () => { window.__visits = []; return { ok: true, history: 130, downloads: 0 }; }),
    settings: (() => {
      const all = { search: { engine: 'google', customUrl: '' }, language: 'system', startup: 'continue', searchSuggestions: true, downloads: { folder: '', askEachTime: false },
        diagnostics: { enabled: true }, defaultZoom: 100, bookmarksBar: false, downloadFolder: '/Users/me/Downloads', defaultBrowser: false, pages: ['history', 'settings', 'extensions'], zoomLevels: [90, 100, 125] };
      if (noDiagnostics) delete all.diagnostics; // a main process older than the switch
      const state = () => JSON.parse(JSON.stringify(all));
      return {
        state: () => Promise.resolve(state()),
        setSearch: rec('setSearch', choice => { all.search = { engine: choice.engine, customUrl: choice.customUrl ?? all.search.customUrl }; return { ok: true, ...state() }; }),
        set: rec('set', (key, value) => { if (key === 'downloads.askEachTime') all.downloads.askEachTime = value; else if (key === 'diagnostics.enabled') all.diagnostics.enabled = value; else all[key] = value; return { ok: true, ...state() }; }),
        chooseFolder: rec('chooseFolder', () => { all.downloads.folder = '/Users/me/Books'; all.downloadFolder = '/Users/me/Books'; return { ok: true, ...state() }; }),
        resetFolder: rec('resetFolder', () => { all.downloads.folder = ''; all.downloadFolder = '/Users/me/Downloads'; return { ok: true, ...state() }; }),
        makeDefault: rec('makeDefault', () => ({ ok: true, ...state() })), openPairing: rec('openPairing', () => ({ ok: true, ...state() })),
      };
    })(),
    importChrome: {
      profiles: () => Promise.resolve([{ id: 'Default', name: 'Me' }, { id: 'Profile 1', name: 'Work' }]),
      run: rec('import', options => ({ errors: options.history ? ['history'] : [], bookmarks: { added: 3, folders: 1, duplicates: 2, unsupported: 0, full: 0 } })),
    },
    downloads: {
      list: () => Promise.resolve(clone(window.__downloads)),
      pause: rec('pause'), resume: rec('resume'), cancel: rec('cancel'), open: rec('open'), show: rec('show'), retry: rec('retry'),
      remove: rec('remove', id => { window.__downloads = window.__downloads.filter(entry => entry.id !== id); return true; }),
      clearFinished: rec('clearFinished', () => { const before = window.__downloads.length; window.__downloads = window.__downloads.filter(entry => entry.state === 'progressing' || entry.state === 'paused'); return before - window.__downloads.length; }),
    },
    history: {
      query: ({ text = '', limit = 100, before = null } = {}) => {
        calls.push(['query', text, limit, before]);
        let list = window.__visits.filter(visit => !text || visit.url.includes(text) || visit.title.includes(text));
        if (before !== null) list = list.slice(list.findIndex(visit => visit.id === before) + 1);
        return Promise.resolve({ entries: clone(list.slice(0, limit)), more: list.length > limit });
      },
      remove: rec('removeVisit', id => { window.__visits = window.__visits.filter(visit => visit.id !== id); return true; }),
      clear: rec('clear', range => { window.__visits = []; return range === 'all' ? 130 : 0; }),
    },
    bookmarks: {
      tree: () => Promise.resolve(clone(tree())),
      search: text => { calls.push(['search', text]); return Promise.resolve(clone(records.filter(record => !record.deleted && record.kind === 'bookmark' && (record.title + record.url).toLowerCase().includes(text.toLowerCase())))); },
      add: item => { calls.push(['add', item]); const record = { id: `n${++seq}`, kind: 'bookmark', parentId: item.parentId, position: 99, title: item.title || item.url, url: item.url }; records.push(record); touch(); return Promise.resolve(record); },
      addFolder: item => { calls.push(['addFolder', item]); const record = { id: `n${++seq}`, kind: 'folder', parentId: item.parentId, position: 99, title: item.title }; records.push(record); touch(); return Promise.resolve(record); },
      update: (id, patch) => { calls.push(['update', id, patch]); const record = records.find(item => item.id === id); Object.assign(record, patch.title !== undefined ? { title: patch.title } : {}, patch.url !== undefined ? { url: patch.url } : {}); touch(); return Promise.resolve(record); },
      move: (id, target) => { calls.push(['move', id, target]); const record = records.find(item => item.id === id); record.parentId = target.parentId; touch(); return Promise.resolve(record); },
      remove: id => { calls.push(['remove', id]); const record = records.find(item => item.id === id); const ids = [id]; record.deleted = true; for (const child of records.filter(item => item.parentId === id)) { child.deleted = true; ids.push(child.id); } touch(); return Promise.resolve(ids); },
      restore: ids => { calls.push(['restore', ids]); for (const id of ids) delete records.find(item => item.id === id).deleted; touch(); return Promise.resolve(ids.length); },
    },
  };
}

// The init script runs in the page, so it gets the function's text and its options.
const initScript = options => `(${fakeBrowser.toString()})(${JSON.stringify(options)})`;

async function open(browser, name, { lang, query = '', noDiagnostics = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: SHOT_DIR ? 2 : 1 });
  await context.route(`http://${name}/**`, route => {
    const url = new URL(route.request().url());
    const file = url.pathname === '/' ? 'internal.html' : url.pathname.slice(1);
    if (!['internal.html', 'internal.js', 'i18n.js'].includes(file)) return route.fulfill({ status: 404, body: '' });
    let body = fs.readFileSync(path.join(DIST, file), 'utf8');
    if (file === 'internal.html') body = body.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '');
    return route.fulfill({ status: 200, contentType: file.endsWith('.html') ? 'text/html' : 'text/javascript', body });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.addInitScript(initScript({ lang, noDiagnostics }));
  await page.goto(`http://${name}/${query}`);
  return { page, context, errors };
}
const calls = page => page.evaluate(() => window.__calls.map(call => call.slice()));
const called = async (page, name) => (await calls(page)).filter(call => call[0] === name);
const clear = page => page.evaluate(() => { window.__calls.length = 0; });
const texts = (page, selector) => page.$$eval(selector, nodes => nodes.map(node => node.textContent.trim()));
const shot = (page, name) => (SHOT_DIR ? page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) }) : null);

(async () => {
  const names = await stale();
  assert.deepEqual(names, [], `apps/browser/ui/dist is stale (${names.join(', ')}): run node scripts/build-browser-ui.js`);
  // The page's CSP allows only scripts of its own scheme, and the page has no other way in.
  const html = fs.readFileSync(path.join(DIST, 'internal.html'), 'utf8');
  assert.match(html, /Content-Security-Policy" content="default-src 'none'; script-src tagent-browser:;/);
  assert.ok(!/<script[^>]*src="https?:/.test(html));
  if (SHOT_DIR) fs.mkdirSync(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch();
  try {
    // ---- Import from Chrome ----
    {
      const { page, context, errors } = await open(browser, 'import');
      await page.waitForSelector('#runImport');
      assert.equal(await page.title(), 'Import from Chrome');
      assert.match(await page.textContent('#passwordNote'), /chrome:\/\/password-manager\/settings.*Bitwarden/);
      await page.click('#runImport');
      await page.waitForSelector('#importResult');
      assert.deepEqual((await called(page, 'import'))[0], ['import', { profile: 'Default', bookmarks: true, history: true }]);
      assert.match(await page.textContent('#importResult'), /Bookmarks added: 3.*Duplicates skipped: 2/);
      assert.match(await page.textContent('body'), /The history could not be read/);
      await shot(page, 'import');
      await page.uncheck('#import-bookmarks');
      await page.uncheck('#import-history');
      assert.equal(await page.isDisabled('#runImport'), true, 'nothing chosen');
      assert.deepEqual(errors, []);
      await context.close();
      const zh = await open(browser, 'import', { lang: 'zh' });
      await zh.page.waitForSelector('#runImport');
      await zh.page.click('#runImport');
      await zh.page.waitForFunction(() => /\u65b0\u589e\u4e66\u7b7e\uff1a3/.test(document.querySelector('#importResult')?.textContent || ''));
      assert.match(await zh.page.textContent('#passwordNote'), /Bitwarden.*\u5220\u9664/);
      await zh.context.close();
    }

    // ---- Downloads ----
    {
      const { page, context, errors } = await open(browser, 'downloads');
      await page.waitForSelector('.download');
      assert.equal(await page.title(), 'Downloads');
      assert.deepEqual(await page.$$eval('.download .name', nodes => nodes.map(node => node.textContent)), ['big.iso', 'paused.zip', 'report.pdf', 'old.pdf', 'stopped.bin', 'broken.bin']);
      assert.deepEqual(await texts(page, '.download .status'), ['800 MB of 2 GB (40%)', 'Paused, 12.5 KB of 50 KB', '1.5 MB', 'File moved or deleted', 'Cancelled', 'Interrupted']);
      assert.deepEqual(await texts(page, '.download .source'), ['files.test', 'files.test', 'docs.test', 'docs.test', 'files.test', 'files.test']);
      // the buttons of each state
      const actions = await page.$$eval('.download', nodes => nodes.map(node => [...node.querySelectorAll('button')].map(button => button.getAttribute('aria-label')).join(',')));
      assert.deepEqual(actions, ['Pause,Cancel', 'Resume,Cancel', 'Open,Show in Finder,Remove from list', 'Retry,Remove from list', 'Retry,Remove from list', 'Retry,Remove from list']);
      assert.equal(await page.$$eval('.download [role="progressbar"]', nodes => nodes.length), 2, 'only the running downloads have a progress bar');
      assert.equal(await page.getAttribute('.download[data-id="d1"] [role="progressbar"]', 'aria-valuenow'), '40');
      await shot(page, 'downloads');
      await clear(page);
      await page.click('.download[data-id="d1"] .act-pause');
      await page.click('.download[data-id="d2"] .act-resume');
      await page.click('.download[data-id="d2"] .act-cancel');
      await page.click('.download[data-id="d3"] .act-show');
      await page.click('.download[data-id="d3"] .act-open');
      await page.click('.download[data-id="d5"] .act-retry');
      assert.deepEqual((await calls(page)).map(call => call.join(':')), ['pause:d1', 'resume:d2', 'cancel:d2', 'show:d3', 'open:d3', 'retry:d5']);
      // an event from the main process reloads the list
      await page.evaluate(() => { window.__downloads[0].state = 'completed'; window.__downloads[0].receivedBytes = window.__downloads[0].totalBytes; window.__emit('downloads'); });
      await page.waitForFunction(() => document.querySelector('.download[data-id="d1"]').dataset.state === 'completed');
      assert.equal(await page.$$eval('.download [role="progressbar"]', nodes => nodes.length), 1);
      // the filter
      await page.fill('#pageSearch', 'docs.test');
      await page.waitForFunction(() => document.querySelectorAll('.download').length === 2);
      await page.fill('#pageSearch', 'zzz');
      await page.waitForSelector('.empty');
      assert.equal(await page.textContent('.empty'), 'No matching downloads');
      await page.fill('#pageSearch', '');
      // remove one, clear the finished
      await page.click('.download[data-id="d4"] .act-remove');
      await page.waitForFunction(() => !document.querySelector('.download[data-id="d4"]'));
      await page.click('#clearFinished');
      await page.waitForFunction(() => document.querySelectorAll('.download').length === 1);
      assert.equal(await page.isDisabled('#clearFinished'), true, 'nothing finished is left');
      await page.evaluate(() => { window.__downloads.length = 0; window.__emit('downloads'); });
      await page.waitForFunction(() => document.querySelector('.empty') && document.querySelector('.empty').textContent === 'No downloads yet');
      assert.deepEqual(errors, []);
      await context.close();
    }

    // ---- History ----
    {
      const { page, context, errors } = await open(browser, 'history');
      await page.waitForSelector('.visit');
      assert.equal(await page.title(), 'History');
      assert.equal(await page.$$eval('.visit', nodes => nodes.length), 100, 'the first page of 100');
      const days = await texts(page, '.dayTitle');
      assert.match(days[0], /^Today - /);
      assert.match(days[1], /^Yesterday - /);
      assert.equal(days.length >= 3, true);
      assert.equal(await page.textContent('.visit .time'), await page.evaluate(() => new Date(window.__visits[0].time).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })));
      assert.equal(await page.textContent('.visit .title'), 'https://site0.test/page', 'no title: the address');
      assert.equal(await page.$$eval('.visit .title', nodes => nodes[1].textContent), 'Title 1');
      assert.equal(await page.getAttribute('.visit .link', 'href'), 'https://site0.test/page');
      await shot(page, 'history');
      // paging
      await clear(page);
      await page.click('#loadMore');
      await page.waitForFunction(() => document.querySelectorAll('.visit').length === 130);
      assert.deepEqual((await called(page, 'query'))[0].slice(0, 4), ['query', '', 100, 901]);
      assert.equal(await page.$('#loadMore'), null);
      // search
      await clear(page);
      await page.fill('#pageSearch', 'site7');
      await page.waitForFunction(() => document.querySelectorAll('.visit').length === 11);
      assert.deepEqual((await called(page, 'query')).pop().slice(0, 3), ['query', 'site7', 100]);
      await page.fill('#pageSearch', 'nothing here');
      await page.waitForSelector('.empty');
      assert.equal(await page.textContent('.empty'), 'No matching pages');
      await page.fill('#pageSearch', '');
      await page.waitForFunction(() => document.querySelectorAll('.visit').length === 100);
      // remove one visit
      await clear(page);
      await page.click('.visit[data-id="1000"] .removeVisit');
      assert.deepEqual((await called(page, 'removeVisit'))[0], ['removeVisit', 1000]);
      await page.waitForFunction(() => !document.querySelector('.visit[data-id="1000"]'));
      // clear: a dialog, a range, the kinds, and a confirmation
      await page.click('#clearHistory');
      await page.waitForSelector('#confirmClear');
      assert.deepEqual(await texts(page, '[role="dialog"] label'), ['Last hour', 'Last 24 hours', 'Last 7 days', 'Last 4 weeks', 'All time',
        'Browsing history', 'Download history', 'Cookies and other site data', 'Cached files']);
      await shot(page, 'history-clear');
      await page.click('[role="dialog"] label:has-text("All time")');
      await clear(page);
      await page.click('#confirmClear');
      assert.deepEqual((await called(page, 'clearData'))[0], ['clearData', { range: 'all', history: true, downloads: false, cookies: false, cache: false }]);
      await page.waitForSelector('.empty');
      assert.equal(await page.textContent('.empty'), 'No history yet');
      assert.deepEqual(errors, []);
      await context.close();
    }

    // ---- Bookmarks ----
    {
      const { page, context, errors } = await open(browser, 'bookmarks');
      await page.waitForSelector('.item');
      assert.equal(await page.title(), 'Bookmarks');
      assert.deepEqual(await texts(page, 'nav .folder'), ['Bookmarks bar', 'Work', 'Other bookmarks']);
      assert.deepEqual(await texts(page, '.item .title'), ['Alpha', 'Work']);
      assert.equal(await page.textContent('.trail'), 'Bookmarks bar');
      assert.equal(await page.getAttribute('.item.bookmark .link', 'href'), 'https://alpha.test/');
      await shot(page, 'bookmarks');
      // open a folder from the list and from the sidebar
      await page.click('.item.folderItem .open');
      await page.waitForFunction(() => document.querySelector('.trail').textContent === 'Bookmarks bar / Work');
      assert.deepEqual(await texts(page, '.item .title'), ['Beta']);
      await page.click('nav .folder[data-id="other"]');
      await page.waitForFunction(() => document.querySelector('.item .title').textContent === 'Omega');
      // search over everything
      await page.fill('#pageSearch', 'beta');
      await page.waitForFunction(() => document.querySelector('.trail').textContent === 'Results for "beta"' && document.querySelector('.item .title') && document.querySelector('.item .title').textContent === 'Beta');
      assert.deepEqual(await texts(page, '.item .title'), ['Beta']);
      await page.fill('#pageSearch', 'qqq');
      await page.waitForSelector('.empty');
      assert.equal(await page.textContent('.empty'), 'No matching bookmarks');
      await page.fill('#pageSearch', '');
      await page.click('nav .folder[data-id="bar"]');
      await page.waitForFunction(() => document.querySelectorAll('.item').length === 2);
      // add a bookmark: the address must be a web address, the folder is the one shown
      await clear(page);
      await page.click('#addBookmark');
      await page.waitForSelector('#saveEdit');
      assert.equal(await page.isDisabled('#saveEdit'), true);
      await page.fill('#editTitle', 'Gamma');
      await page.fill('#editUrl', 'javascript:alert(1)');
      assert.equal(await page.isDisabled('#saveEdit'), true, 'javascript: is not accepted');
      await page.fill('#editUrl', 'https://gamma.test/');
      await shot(page, 'bookmarks-edit');
      await page.click('#saveEdit');
      await page.waitForFunction(() => document.querySelectorAll('.item').length === 3);
      assert.deepEqual((await called(page, 'add'))[0], ['add', { title: 'Gamma', url: 'https://gamma.test/', parentId: 'bar' }]);
      // a new folder
      await page.click('#addFolder');
      await page.fill('#editTitle', 'Reading');
      await page.click('#saveEdit');
      await page.waitForFunction(() => document.querySelectorAll('.item').length === 4);
      assert.deepEqual((await called(page, 'addFolder'))[0], ['addFolder', { title: 'Reading', parentId: 'bar' }]);
      // edit and move to another folder
      await clear(page);
      await page.click('.item[data-id="a"] .edit');
      assert.equal(await page.inputValue('#editTitle'), 'Alpha');
      assert.equal(await page.inputValue('#editUrl'), 'https://alpha.test/');
      await page.fill('#editTitle', 'Alpha 2');
      await page.click('#editFolder');
      await page.click('[role="listbox"] li:has-text("Other bookmarks")');
      await page.click('#saveEdit');
      await page.waitForFunction(() => !document.querySelector('.item[data-id="a"]'));
      assert.deepEqual((await called(page, 'update'))[0], ['update', 'a', { title: 'Alpha 2', url: 'https://alpha.test/' }]);
      assert.deepEqual((await called(page, 'move'))[0], ['move', 'a', { parentId: 'other' }]);
      // delete a folder with Undo: the folder and its content come back
      await clear(page);
      await page.click('.item[data-id="w"] .delete');
      await page.waitForFunction(() => !document.querySelector('.item[data-id="w"]'));
      assert.deepEqual((await called(page, 'remove'))[0], ['remove', 'w']);
      await page.waitForSelector('#undoDelete');
      assert.match(await page.textContent('[role="presentation"] .MuiSnackbarContent-message, .MuiSnackbarContent-message'), /Deleted "Work"/);
      await page.click('#undoDelete');
      await page.waitForSelector('.item[data-id="w"]');
      assert.deepEqual((await called(page, 'restore'))[0], ['restore', ['w', 'b']]);
      assert.deepEqual(errors, []);
      await context.close();
    }

    // ?folder= opens that folder
    {
      const { page, context, errors } = await open(browser, 'bookmarks', { query: '?folder=w' });
      await page.waitForFunction(() => document.querySelector('.trail') && document.querySelector('.trail').textContent === 'Bookmarks bar / Work');
      assert.deepEqual(await texts(page, '.item .title'), ['Beta']);
      assert.deepEqual(errors, []);
      await context.close();
    }

    // Settings: the radio rows take effect at once, the custom address is saved with its button and a refused one is not sent.
    for (const lang of ['', 'zh']) {
      const { page, context, errors } = await open(browser, 'settings', { lang });
      await page.waitForSelector('.engine');
      const marked = () => page.getAttribute('.engine[aria-checked="true"]', 'data-engine');
      assert.equal(await marked(), 'google');
      for (const box of await page.$$eval('.engine', rows => rows.map(row => row.getBoundingClientRect().height))) assert.ok(box >= 44, `row ${box}px`);
      await page.click('.engine[data-engine="bing"]');
      await page.waitForSelector('.engine[data-engine="bing"][aria-checked="true"]');
      await page.click('.engine[data-engine="custom"]');
      assert.equal((await called(page, 'setSearch')).length, 1, 'Custom without a saved address waits for Save');
      await page.fill('#customUrl', 'https://find.example/');
      await page.click('#saveCustom');
      const message = lang ? '\u7f51\u5740\u4e2d\u5fc5\u987b\u7528 %s \u6807\u51fa\u641c\u7d22\u8bcd\u7684\u4f4d\u7f6e' : 'The address must contain %s where the search words go';
      await page.waitForFunction(text => document.querySelector('#customForm').textContent.includes(text), message);
      assert.equal((await called(page, 'setSearch')).length, 1, 'a refused address is not sent');
      await page.fill('#customUrl', 'https://find.example/?q=%s');
      await page.click('#saveCustom');
      await page.waitForFunction(text => document.querySelector('#customForm').textContent.includes(text), lang ? '\u5df2\u4fdd\u5b58' : 'Saved');
      assert.deepEqual((await called(page, 'setSearch'))[1], ['setSearch', { engine: 'custom', customUrl: 'https://find.example/?q=%s' }]);
      // The switches and choices take effect at once; the folder comes from the dialog of the app.
      // Diagnostics: on until the person turns it off; the sentence under it says which.
      const diagnostics = page.locator('#diagnosticsRow');
      assert.equal(await diagnostics.locator('input').isChecked(), true);
      assert.match(await diagnostics.textContent(), lang ? /\u4e3b\u5f15\u64ce/ : /being sent to the main engine/);
      await page.click('#diagnosticsRow');
      await page.waitForFunction(() => !document.querySelector('#diagnosticsRow input').checked);
      assert.match(await diagnostics.textContent(), lang ? /\u4e0d/ : /not recorded and not sent/);
      await page.click('#suggestionsRow');
      await page.click('#askRow');
      await page.click('#chooseFolder');
      await page.waitForSelector('#resetFolder');
      assert.match(await page.textContent('#folderRow'), /\/Users\/me\/Books/);
      await page.click('#resetFolder');
      await page.click('#language');
      await page.click('li[data-value="zh"]');
      await page.waitForFunction(() => window.__calls.some(call => call[0] === 'set' && call[1] === 'language'));
      await page.click('#makeDefault');
      await page.click('#pairingRow');
      assert.deepEqual((await called(page, 'set')).map(call => call.slice(1)), [['diagnostics.enabled', false], ['searchSuggestions', false], ['downloads.askEachTime', true], ['language', 'zh']]);
      assert.equal(await page.locator('#siteSettingsRow').count(), 0, 'a row only for a page that exists');
      assert.equal(await page.locator('#clearDataRow').count(), 1);
      assert.equal(await page.inputValue('#customUrl'), 'https://find.example/?q=%s');
      await shot(page, lang ? 'settings-zh' : 'settings');
      // In Chinese the language door also asks for the dictionary files it has already (404 here, as on the other pages).
      assert.deepEqual(lang ? errors.filter(text => !text.includes('404')) : errors, []);
      await context.close();
    }

    // A main process that gives no diagnostics value: the page draws all its other rows, without the switch.
    {
      const { page, context, errors } = await open(browser, 'settings', { noDiagnostics: true });
      await page.waitForSelector('.engine');
      assert.equal(await page.locator('#diagnosticsRow').count(), 0);
      assert.equal(await page.locator('#pairingRow').count(), 1);
      assert.deepEqual(errors, []);
      await context.close();
    }

    // The Chinese pages: titles, buttons and sentences come from the project's dictionary.
    {
      const zh = await open(browser, 'downloads', { lang: 'zh' });
      await zh.page.waitForSelector('.download');
      await zh.page.waitForFunction(() => document.querySelector('.download .status').textContent === '800 MB / 2 GB\uff0840%\uff09');
      assert.equal(await zh.page.getAttribute('.download[data-id="d1"] .act-pause', 'aria-label'), '\u6682\u505c');
      assert.equal(await zh.page.getAttribute('#pageSearch', 'placeholder'), '\u641c\u7d22\u4e0b\u8f7d\u5185\u5bb9');
      await shot(zh.page, 'downloads-zh');
      await zh.context.close();
      const hz = await open(browser, 'history', { lang: 'zh' });
      await hz.page.waitForSelector('.visit');
      await hz.page.waitForFunction(() => /^\u4eca\u5929 - /.test(document.querySelector('.dayTitle').textContent));
      assert.equal(await hz.page.textContent('#clearHistory'), '\u6e05\u9664\u6d4f\u89c8\u6570\u636e');
      await hz.context.close();
    }
    console.log('browser pages ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
