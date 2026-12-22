// The Chrome Web Store in the real T-Agent Browser (apps/browser, Electron, no window shown), with a local stand-in for Google's update service
// and packages signed with test keys: the button on a store page address, the confirmation, the install under the store's id, updates (plain,
// one that asks for more, one that does not load, a store that dropped it) and who may call what. The store page itself is never loaded: the tab
// stays on the store's address with the network answered by the test.
// "Chrome Web Store install and updates" in docs/design/browser-app-extensions.md.
//   - needs a Mac with a login session and `cd apps/browser && npm install`; otherwise skipped (TA_SKIP_ELECTRON_BROWSER=1 skips it too).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { makeKey, makeSignedCrx3 } = require('./fixtures/browser-extensions/make-crx');
const { uiWindow } = require('./helpers/browser-app');

const APP = path.join(__dirname, '..', 'apps', 'browser');
const ELECTRON = path.join(APP, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
const ENTRY = path.join(__dirname, 'fixtures', 'browser-extensions', 'webstore-app', 'main.js');

function skipReason() {
  if (process.env.TA_SKIP_ELECTRON_BROWSER === '1') return 'TA_SKIP_ELECTRON_BROWSER=1';
  if (process.platform !== 'darwin') return 'macOS only';
  if (!fs.existsSync(ELECTRON)) return 'Electron is not installed (cd apps/browser && npm install)';
  return '';
}

async function until(read, ok, what, ms = 20000) {
  const end = Date.now() + ms;
  let value;
  while (Date.now() < end) {
    try { value = await read(); if (ok(value)) return value; } catch (error) { value = error.message; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail(`timed out waiting for ${what}; last value: ${JSON.stringify(value)}`);
}

const developer = makeKey('rsa');
const publisher = makeKey('ec');
const reports = [];

function extension(version, extra = {}) {
  return {
    'manifest.json': JSON.stringify({ manifest_version: 3, name: '__MSG_name__', default_locale: 'en', version, permissions: ['storage', 'nativeMessaging'], host_permissions: ['http://127.0.0.1/*'], background: { service_worker: 'worker.js' }, action: { default_title: 'Store test' }, ...extra }),
    '_locales/en/messages.json': JSON.stringify({ name: { message: 'Store test extension' } }),
    'worker.js': `chrome.storage.local.get('first', async found => {
      const first = found.first || '${version}';
      await chrome.storage.local.set({ first });
      fetch(BASE + '/__report', { method: 'POST', body: JSON.stringify({ version: chrome.runtime.getManifest().version, id: chrome.runtime.id, first }) });
    });`,
  };
}

// The stand-in: what the store offers now is `offer`.
function startService() {
  const seen = [];
  const state = { offer: null, gone: false };
  let base = '';
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, base);
    if (req.method === 'POST' && url.pathname === '/__report') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => { reports.push(JSON.parse(body)); res.writeHead(200); res.end('ok'); });
      return;
    }
    if (url.pathname === '/__cookie') { res.writeHead(200, { 'set-cookie': 'person=me; Path=/; Max-Age=3600', 'content-type': 'text/html' }); res.end('<title>Cookie</title>'); return; }
    if (url.pathname !== '/service' && url.pathname !== '/package') { res.writeHead(404); res.end(); return; }
    seen.push({ url, cookie: req.headers.cookie || null, authorization: req.headers.authorization || null });
    if (url.pathname === '/service' && url.searchParams.get('response') === 'updatecheck') {
      const app = state.gone ? `<app appid="${developer.id}" status="error-unknownApplication"/>`
        : `<app appid="${developer.id}" status="ok"><updatecheck status="ok" version="${state.offer.version}" codebase="${base}/package"/></app>`;
      res.writeHead(200, { 'content-type': 'text/xml' });
      res.end(`<gupdate protocol="2.0">${app}</gupdate>`);
      return;
    }
    if (url.pathname === '/service') { res.writeHead(302, { location: `${base}/package` }); res.end(); return; }
    res.writeHead(200, { 'content-type': 'application/x-chrome-extension' });
    res.end(state.offer.body);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${server.address().port}`;
    resolve({ server, base, seen, state });
  }));
}

test('Chrome Web Store: add from the store page, update, approve, keep the old version on failure', { timeout: 240000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const service = await startService();
  const { base, state, seen } = service;
  const offer = (version, extra, options = {}) => {
    const files = extension(version, extra);
    files['worker.js'] = `const BASE = '${base}';\n${files['worker.js']}`;
    state.offer = { version, body: makeSignedCrx3(files, { developer, publisher, ...options }) };
  };
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-webstore-app-'));
  fs.writeFileSync(path.join(userData, 'webstore-test.json'), JSON.stringify({ serviceUrl: `${base}/service`, publisherKeyHash: publisher.hash }));
  const storeUrl = `https://chromewebstore.google.com/detail/store-test/${developer.id}`;
  let app;
  const launch = () => _electron.launch({ executablePath: ELECTRON, args: [ENTRY], env: { ...process.env, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_START_URL: `${base}/__cookie` }, timeout: 60000 });
  try {
    app = await launch();
    let ui = await uiWindow(app);
    const button = () => ui.evaluate(() => { const node = document.getElementById('storeInstall'); return node ? [node.textContent, node.disabled] : null; });
    // The store's address is answered by the test itself; nothing goes to the real store.
    const openStore = async () => {
      // The window's own first tab comes first, or it would take the place in front.
      await until(() => ui.evaluate(() => window.tagentBrowser.tabs.list()), value => value.tabs.length >= 1, 'the first tab');
      await app.evaluate(({ session }) => {
        const profile = session.fromPartition('persist:tagent-browser');
        if (!profile.protocol.isProtocolHandled('https')) profile.protocol.handle('https', () => new Response('<title>Store page</title><button onclick="1">Add to Chrome</button>', { headers: { 'content-type': 'text/html' } }));
      });
      await ui.evaluate(url => window.tagentBrowser.tabs.create(url), storeUrl);
    };
    const confirmWindow = () => until(() => app.windows().find(page => page.url().endsWith('confirm.html') && !page.isClosed()), Boolean, 'the confirmation window');
    const answer = async (id, check) => {
      const page = await confirmWindow();
      await page.waitForSelector(`#${id}`);
      if (check) await check(page);
      const closed = page.waitForEvent('close');
      await page.click(`#${id}`).catch(() => {});
      await closed;
    };
    const installed = () => ui.evaluate(() => window.tagentBrowser.extensions.state()).then(value => value.extensions);
    const version = () => JSON.parse(fs.readFileSync(path.join(userData, 'extensions.json'), 'utf8')).extensions[0].version;
    const reportOf = wanted => until(() => reports.find(report => report.version === wanted), Boolean, `the worker of version ${wanted}`);

    await t.test('with extension support off the button offers to turn it on; nothing is downloaded', async () => {
      offer('1.0.0');
      await openStore();
      assert.deepEqual(await until(button, Boolean, 'the button'), ['Turn on extensions to add', false]);
      await ui.click('#storeInstall');
      await answer('cancel');
      assert.equal((await ui.evaluate(() => window.tagentBrowser.extensions.state())).settingEnabled, false);
      await ui.click('#storeInstall');
      await answer('confirm');
      await until(() => ui.evaluate(() => window.tagentBrowser.extensions.state()), value => value.settingEnabled, 'the setting');
      assert.equal(seen.length, 0);
      await app.close();
      app = await launch();
      ui = await uiWindow(app);
      await until(() => ui.evaluate(() => window.tagentBrowser.tabs.list()), value => value.tabs.length >= 1, 'the tabs');
    });

    await t.test('the button is only on a store page; cancel installs nothing and writes nothing', async () => {
      await until(() => ui.evaluate(() => window.tagentBrowser.tabs.list()), value => value.tabs.length >= 1, 'the tabs');
      await ui.evaluate(url => window.tagentBrowser.tabs.create(url), `${base}/__cookie`);
      await until(button, value => value === null, 'no button on another page');
      assert.deepEqual(await ui.evaluate(() => window.tagentBrowser.extensions.storeInstall()), { error: 'This is not an extension page of the Chrome Web Store' });
      await openStore();
      await until(button, value => value && value[0] === 'Add to browser', 'the button');
      await ui.click('#storeInstall');
      await answer('cancel', async page => {
        const text = await page.textContent('body');
        for (const part of ['Add this extension?', 'Store test extension', 'Version 1.0.0', 'Read and change your data on these sites', '127.0.0.1', 'Talk to other programs on this computer', 'Some features may not work in this browser: nativeMessaging']) assert.ok(text.includes(part), part);
        assert.equal(await page.evaluate(() => [typeof require, typeof tagentBrowser, document.activeElement.id].join(',')), 'undefined,undefined,cancel');
      });
      assert.deepEqual(await installed(), []);
      assert.equal(fs.existsSync(path.join(userData, 'Default', 'Extensions')), false);
    });

    await t.test('a package that does not verify installs nothing and says so', async () => {
      offer('1.0.0', {}, { publisher: null });
      await until(button, value => value && value[0] === 'Add to browser' && !value[1], 'the button');
      await ui.click('#storeInstall');
      await answer('cancel', async page => assert.match(await page.textContent('body'), /could not be verified/));
      assert.deepEqual(await installed(), []);
    });

    await t.test('adding it gives it the store id; the requests carried nothing about the person', async () => {
      offer('1.0.0');
      await ui.click('#storeInstall');
      await answer('confirm');
      const [entry] = await until(installed, list => list.length === 1 && list[0].loaded, 'the extension');
      assert.deepEqual([entry.id, entry.name, entry.version, entry.source, entry.enabled], [developer.id, 'Store test extension', '1.0.0', 'webstore', true]);
      assert.equal((await reportOf('1.0.0')).id, developer.id);
      await until(button, value => value && value[0] === 'Added' && value[1], 'the button to say so');
      assert.ok(seen.length >= 2);
      assert.deepEqual(seen.filter(request => request.cookie || request.authorization), []);
    });

    const inManager = code => app.evaluate(async ({ webContents }, source) => {
      const page = webContents.getAllWebContents().find(c => c.getURL() === 'tagent-browser://extensions/');
      return page ? page.executeJavaScript(source) : null;
    }, code);

    await t.test('an update with the same access is applied by itself and keeps the stored data', async () => {
      await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('extensions').click());
      await until(() => inManager("document.querySelectorAll('li.extension').length"), count => count === 1, 'the Extensions page');
      offer('1.1.0');
      await inManager("document.getElementById('updateNow').click()");
      assert.equal((await reportOf('1.1.0')).first, '1.0.0', 'the stored data of the first version is still there');
      assert.equal(version(), '1.1.0');
      await until(() => inManager("document.getElementById('lastCheck').textContent"), text => /^Last checked /.test(text), 'the time of the check');
      const checked = seen.filter(request => request.url.searchParams.get('response') === 'updatecheck');
      assert.equal(checked[0].url.searchParams.get('x'), `id=${developer.id}&v=1.0.0&uc=`);
    });

    await t.test('an update that asks for more waits for the person', async () => {
      offer('2.0.0', { permissions: ['storage', 'nativeMessaging', 'cookies'] });
      await inManager('window.tagentBrowser.extensions.checkUpdates()');
      const [entry] = await installed();
      assert.deepEqual([entry.version, entry.pendingVersion], ['1.1.0', '2.0.0']);
      await until(() => inManager("document.querySelector('.pending') && document.querySelector('.pending').textContent"), Boolean, 'the mark');
      await inManager("document.querySelector('button.review').click()");
      await answer('cancel', async page => assert.match(await page.textContent('body'), /Read and change cookies/));
      assert.equal(version(), '1.1.0');
      await inManager("document.querySelector('button.review').click()");
      await answer('confirm');
      await until(installed, list => list[0].version === '2.0.0' && !list[0].pendingVersion && list[0].loaded, 'the approved version');
      await reportOf('2.0.0');
    });

    await t.test('a version that does not load leaves the old one; an older one is never taken', async () => {
      offer('3.0.0', { content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['missing.js'] }], permissions: ['storage', 'nativeMessaging', 'cookies'] });
      const after = await inManager('window.tagentBrowser.extensions.checkUpdates()');
      assert.match(after.updateError, /did not load/);
      assert.deepEqual([after.extensions[0].version, after.extensions[0].loaded, after.extensions[0].error], ['2.0.0', true, null]);
      assert.equal(version(), '2.0.0');
      offer('1.0.0');
      const older = await inManager('window.tagentBrowser.extensions.checkUpdates()');
      assert.deepEqual([older.extensions[0].version, older.updateError], ['2.0.0', null]);
    });

    await t.test('an extension the store dropped stays and is marked', async () => {
      state.gone = true;
      const after = await inManager('window.tagentBrowser.extensions.checkUpdates()');
      assert.deepEqual([after.extensions[0].unavailable, after.extensions[0].loaded], [true, true]);
      await until(() => inManager("Boolean(document.querySelector('.unavailable'))"), Boolean, 'the mark');
    });

    await t.test('the Extensions page has no toolbar requests, and Remove takes the extension away after a confirmation', async () => {
      assert.equal(await inManager('typeof window.tagentBrowser.extensions.storeInstall'), 'undefined');
      await inManager("document.querySelector('button.remove').click()");
      await inManager("new Promise(resolve => setTimeout(resolve, 300)).then(() => document.getElementById('confirmRemove').click())");
      await until(installed, list => list.length === 0, 'the extension to be removed');
    });
  } finally {
    if (app) await app.close().catch(() => {});
    await new Promise(resolve => service.server.close(resolve));
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
