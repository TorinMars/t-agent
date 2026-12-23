// What websites may do in the real T-Agent Browser (apps/browser, Electron, headless) and what happens when a page fails, with local test pages
// only: full screen, the clipboard, the permission question and its three answers, a link for another application, the error page, a self-signed
// certificate, HTTP sign-in, leaving a page with unsaved changes, a crashed tab, clearing data, the site settings page, and the rule that a tab a
// session holds gets nothing. "Websites" in docs/design/browser-app-sites.md. The native dialogs are replaced in the main process by answers of the
// test; no real camera, application, notification or system consent is used.
//   - needs a Mac, `openssl` and `cd apps/browser && npm install`; TA_SKIP_ELECTRON_BROWSER=1 skips it (an expensive test of scripts/test-manifest.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { bridgeServer, memoryDb, waitFor } = require('./helpers/fake-browser-ext');
const { uiWindow, systemClipboard } = require('./helpers/browser-app');

const APP = path.join(__dirname, '..', 'apps', 'browser');
const ELECTRON = path.join(APP, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
const SHOTS = process.env.TA_SITES_SHOTS || ''; // set to a folder to keep screenshots

function skipReason() {
  if (process.env.TA_SKIP_ELECTRON_BROWSER === '1') return 'TA_SKIP_ELECTRON_BROWSER=1';
  if (process.platform !== 'darwin') return 'macOS only';
  if (!fs.existsSync(ELECTRON)) return 'Electron is not installed (cd apps/browser && npm install)';
  return '';
}

const PAGE = '<!doctype html><title>Site page</title><button id="b" style="position:absolute;left:10px;top:10px;width:120px;height:40px">Press</button><a id="mail" href="mailto:someone@example.com">mail</a>';

function listen(server, port = 0) {
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve(server)));
}
const close = server => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });

function handler(request, response) {
  if (request.url === '/private') {
    if (request.headers.authorization !== `Basic ${Buffer.from('ann:secret').toString('base64')}`) {
      response.writeHead(401, { 'www-authenticate': 'Basic realm="Test zone"', 'content-type': 'text/html' });
      response.end('<title>Refused</title>sign in needed');
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<title>Signed in</title>inside');
    return;
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...(request.url === '/cookie' ? { 'set-cookie': 'kept=1; Max-Age=3600' } : {}) });
  response.end(PAGE);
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
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// The app and the helpers that look at it from the main process.
async function launch(userData, startUrl, extraEnv = {}) {
  const { _electron } = require('playwright');
  const app = await _electron.launch({
    executablePath: ELECTRON, args: [APP, '--use-fake-device-for-media-stream'], timeout: 60000,
    env: { ...process.env, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_START_URL: startUrl, ...extraEnv },
  });
  const ui = await uiWindow(app);
  const list = () => ui.evaluate(() => window.tagentBrowser.tabs.list());
  // The native dialogs answer what the test says, and remember what was asked.
  await app.evaluate(({ dialog, shell, app: electronApp }) => {
    globalThis.asked = [];
    globalThis.answers = [];
    dialog.showMessageBox = async (_window, options) => { globalThis.asked.push(options); const next = globalThis.answers.shift() ?? { response: 0 }; return { checkboxChecked: false, ...next }; };
    dialog.showMessageBoxSync = (_window, options) => { globalThis.asked.push(options); return (globalThis.answers.shift() ?? { response: 0 }).response; };
    globalThis.opened = [];
    shell.openExternal = async url => { globalThis.opened.push(url); };
    electronApp.getApplicationNameForProtocol = () => 'Test Mail';
  });
  const asked = () => app.evaluate(() => globalThis.asked);
  const answer = (...values) => app.evaluate((_electron, next) => { globalThis.answers.push(...next); }, values);
  const forget = () => app.evaluate(() => { globalThis.asked.length = 0; globalThis.answers.length = 0; });
  // Runs in the tab showing exactly this address, with a user gesture.
  const inPage = (url, code) => app.evaluate(async ({ webContents }, [wanted, source]) => {
    const found = webContents.getAllWebContents().find(c => c.getURL() === wanted);
    if (!found) return '__none__';
    return Promise.race([found.executeJavaScript(source, true), new Promise(resolve => setTimeout(() => resolve('__hang__'), 5000))]);
  }, [url, code]);
  const press = url => app.evaluate(async ({ webContents }, wanted) => {
    const found = webContents.getAllWebContents().find(c => c.getURL() === wanted);
    found.focus();
    for (const type of ['mouseDown', 'mouseUp']) found.sendInputEvent({ type, x: 40, y: 25, button: 'left', clickCount: 1 });
    await new Promise(resolve => setTimeout(resolve, 200));
  }, url);
  const shot = async (url, name) => {
    if (!SHOTS) return;
    const data = await app.evaluate(async ({ webContents }, wanted) => {
      const found = webContents.getAllWebContents().find(c => c.getURL() === wanted);
      return (await found.capturePage()).toPNG().toString('base64');
    }, url);
    fs.writeFileSync(path.join(SHOTS, name), Buffer.from(data, 'base64'));
  };
  const open = url => ui.evaluate(wanted => window.tagentBrowser.tabs.create(wanted), url);
  return { app, ui, list, asked, answer, forget, inPage, press, shot, open };
}

const CAMERA = "navigator.mediaDevices.getUserMedia({ video: true }).then(stream => { stream.getTracks().forEach(t => t.stop()); return 'ok'; }, error => error.name)";

test('websites in T-Agent Browser: permissions, error and certificate pages, sign-in, leaving, a crash, clearing data', { timeout: 240000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-sites-electron-'));
  const userData = path.join(temp, 'profile');
  fs.mkdirSync(userData);
  childProcess.execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(temp, 'key.pem'), '-out', path.join(temp, 'cert.pem'), '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
  const pages = await listen(http.createServer(handler));
  const secure = await listen(https.createServer({ key: fs.readFileSync(path.join(temp, 'key.pem')), cert: fs.readFileSync(path.join(temp, 'cert.pem')) }, handler));
  const base = `http://127.0.0.1:${pages.address().port}`;
  const tls = `https://127.0.0.1:${secure.address().port}/`;
  const gone = await listen(http.createServer(handler));
  const gonePort = gone.address().port;
  await close(gone);
  const goneUrl = `http://127.0.0.1:${gonePort}/`;
  let run;
  let back = null;
  const home = `${base}/`;
  const activate = url => run.list().then(state => run.ui.evaluate(id => window.tagentBrowser.tabs.activate(id), state.tabs.find(tab => tab.url === url).id));
  const tabOn = url => run.list().then(state => state.tabs.find(tab => tab.url === url));
  try {
    run = await launch(userData, home);
    await until(run.list, s => s.tabs[0]?.title === 'Site page', 'the start page');

    await t.test('full screen: the page takes the whole window and gives it back', async () => {
      const bounds = () => run.app.evaluate(({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows()[0]; return { content: win.contentView.getBounds(), view: win.contentView.children.find(v => v.getVisible()).getBounds() }; });
      assert.equal(await run.inPage(home, "document.documentElement.requestFullscreen().then(() => 'ok', e => e.name)"), 'ok');
      await until(bounds, b => b.view.y === 0 && b.view.height === b.content.height, 'the page to cover the window');
      await run.inPage(home, 'document.exitFullscreen()');
      await until(bounds, b => b.view.y === 80, 'the UI strip to come back');
    });

    const skipCopy = !systemClipboard && 'Chromium copies to the system pasteboard: set TA_TEST_SYSTEM_CLIPBOARD=1 on a computer nobody uses';
    await t.test('writing to the clipboard on a gesture works without a question', { skip: skipCopy }, async () => {
      const before = await run.app.evaluate(({ clipboard }) => clipboard.readText());
      try {
        assert.equal(await run.inPage(home, "navigator.clipboard.writeText('from the sites test').then(() => 'ok', e => e.name)"), 'ok');
        assert.equal(await run.app.evaluate(({ clipboard }) => clipboard.readText()), 'from the sites test');
      } finally { await run.app.evaluate(({ clipboard }, value) => clipboard.writeText(value), before); }
      assert.equal((await run.asked()).length, 0);
    });

    await t.test('the camera question: Block is remembered, Allow this time lasts for the page, Always allow is saved', async () => {
      await run.answer({ response: 0 });
      assert.equal(await run.inPage(home, CAMERA), 'NotAllowedError');
      const first = (await run.asked())[0];
      assert.equal(first.message, `${base} wants to use your camera`);
      assert.deepEqual(first.buttons, ['Block', 'Allow this time', 'Always allow']);
      assert.equal(first.defaultId, 0);
      assert.equal(await run.inPage(home, CAMERA), 'NotAllowedError');
      assert.equal((await run.asked()).length, 1, 'a blocked site is not asked again');
      const saved = () => JSON.parse(fs.readFileSync(path.join(userData, 'site-permissions.json'), 'utf8')).sites;
      assert.deepEqual(saved(), { [base]: { camera: 'block' } });

      // The person forgets it on the settings page: it is asked again.
      await run.forget();
      await run.ui.evaluate(() => window.tagentBrowser.chrome.siteSettings());
      const settingsUrl = `tagent-browser://site-settings/?origin=${encodeURIComponent(base)}`;
      await until(() => run.inPage(settingsUrl, "document.querySelector('.site [data-kind=camera]')?.textContent || ''"), text => text.includes('Block'), 'the settings page');
      await run.shot(settingsUrl, 'site-settings.png');
      await run.inPage(settingsUrl, `window.tagentBrowser.siteSettings.set(${JSON.stringify(base)}, 'camera', 'ask').then(() => 'ok')`);
      await activate(home);
      await run.answer({ response: 1 });
      assert.equal(await run.inPage(home, CAMERA), 'ok');
      assert.equal(await run.inPage(home, CAMERA), 'ok', 'still allowed on the same page');
      assert.equal((await run.asked()).length, 1);
      await run.inPage(home, 'location.reload()');
      await sleep(800);
      await run.forget();
      await run.answer({ response: 2 });
      assert.equal(await run.inPage(home, CAMERA), 'ok');
      assert.equal((await run.asked()).length, 1, 'asked again after the page was left');
      assert.deepEqual(saved(), { [base]: { camera: 'allow' } });
      await run.forget();
    });

    await t.test('a link for another application: Cancel does nothing, Open hands it over, the checkbox remembers it', async () => {
      await run.inPage(home, "document.getElementById('mail').click()");
      await until(run.asked, list => list.length === 1, 'the question');
      assert.equal((await run.asked())[0].message, `${base} wants to open Test Mail`);
      assert.deepEqual((await run.asked())[0].buttons, ['Cancel', 'Open']);
      await sleep(200);
      assert.deepEqual(await run.app.evaluate(() => globalThis.opened), []);
      await run.answer({ response: 1, checkboxChecked: true });
      await run.inPage(home, "document.getElementById('mail').click()");
      await until(() => run.app.evaluate(() => globalThis.opened), list => list.length === 1, 'the link to be opened');
      assert.equal((await run.list()).tabs[0].url, home, 'the tab stays where it was');
      await sleep(1700);
      await run.inPage(home, "window.open('mailto:other@example.com'); 1");
      await until(() => run.app.evaluate(() => globalThis.opened), list => list.length === 2, 'window.open of a remembered kind');
      assert.equal((await run.asked()).length, 2);
      await run.forget();
    });

    await t.test('a load that fails shows the error page, keeps the address, and Retry works when the server is back', async () => {
      await run.open(goneUrl);
      await until(run.list, s => s.tabs.some(tab => tab.url === goneUrl && tab.title === `127.0.0.1:${gonePort}`), 'the error page');
      assert.equal(await run.inPage(goneUrl, "document.querySelector('h1').textContent"), 'The connection was refused');
      await run.shot(goneUrl, 'error-page.png');
      back = await listen(http.createServer(handler), gonePort);
      await run.inPage(goneUrl, "document.getElementById('retry').click()");
      await until(run.list, s => s.tabs.some(tab => tab.url === goneUrl && tab.title === 'Site page'), 'the retry to load the page');
    });

    await t.test('a self-signed certificate warns, goes on only by the person, and marks the tab', async () => {
      await run.open(tls);
      await until(() => run.inPage(tls, "document.getElementById('proceed') ? document.querySelector('h1').textContent : ''"), text => text === 'Your connection is not private', 'the warning');
      assert.equal((await tabOn(tls)).certificateError, true);
      await run.inPage(tls, "document.getElementById('advanced').click()");
      await run.shot(tls, 'certificate-warning.png');
      await run.inPage(tls, "document.getElementById('proceed').click()");
      await until(run.list, s => s.tabs.some(tab => tab.url === tls && tab.title === 'Site page'), 'the page after Proceed');
      assert.equal((await tabOn(tls)).certificateError, true, 'still marked as not secure');
    });

    await t.test('HTTP sign-in: Cancel shows the refusal, the right password loads the page', async () => {
      const signIn = async () => {
        const end = Date.now() + 15000;
        while (Date.now() < end) { const found = run.app.windows().find(w => w.url().endsWith('signin.html') && !w.isClosed()); if (found) { await found.waitForSelector('#signInUser'); return found; } await sleep(100); }
        throw new Error('the sign-in window did not open');
      };
      // An answer closes the sign-in window, at times before the click that gave it is acknowledged: the click then fails with "page has been
      // closed" although it did its work.
      const press = async (page, button) => {
        const closed = page.isClosed() ? Promise.resolve() : page.waitForEvent('close', { timeout: 15000 });
        await page.waitForSelector(button);
        await page.click(button).catch(error => { if (!page.isClosed()) throw error; });
        await closed;
      };
      await run.open(`${base}/private`);
      let page = await signIn();
      assert.match(await page.textContent('#signInRealm'), /Test zone/);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'sign-in.png') });
      await press(page, '#signInCancel');
      await until(run.list, s => s.tabs.some(tab => tab.title === 'Refused'), 'the refusal page');
      const tab = await tabOn(`${base}/private`);
      await run.ui.evaluate(id => window.tagentBrowser.tabs.reload(id), tab.id);
      page = await signIn();
      await page.fill('#signInUser', 'ann');
      await page.fill('#signInPassword', 'secret');
      await press(page, '#signInOk');
      await until(run.list, s => s.tabs.some(item => item.title === 'Signed in'), 'the page behind the sign-in');
    });

    await t.test('a tab whose process ended offers Reload and keeps its title', async () => {
      await activate(home);
      await run.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find(c => c.getURL() === url).forcefullyCrashRenderer(), home);
      const crash = () => run.app.evaluate(async ({ webContents }) => {
        for (const c of webContents.getAllWebContents()) {
          if (c.getURL() !== 'about:blank' || c.isCrashed()) continue;
          const found = await c.executeJavaScript("document.getElementById('reload') ? document.querySelector('h1').textContent : ''").catch(() => '');
          if (found) return { id: c.id, found };
        }
        return null;
      });
      const view = await until(crash, Boolean, 'the crash page');
      assert.equal(view.found, 'The page stopped working');
      assert.equal((await run.list()).tabs[0].title, 'Site page');
      if (SHOTS) {
        const data = await run.app.evaluate(async ({ webContents }, id) => (await webContents.fromId(id).capturePage()).toPNG().toString('base64'), view.id);
        fs.writeFileSync(path.join(SHOTS, 'crashed-tab.png'), Buffer.from(data, 'base64'));
      }
      await run.app.evaluate(({ webContents }, id) => webContents.fromId(id).executeJavaScript("document.getElementById('reload').click()"), view.id);
      await until(() => run.inPage(home, 'document.title'), title => title === 'Site page', 'the page again');
      await until(crash, value => !value, 'the crash page to go');
    });

    await t.test('clear browsing data removes a cookie and keeps the pairing file, the bookmarks and the site permissions', async () => {
      fs.writeFileSync(path.join(userData, 'bridge-pairing.json'), '{"keep":true}');
      await run.ui.evaluate(url => window.tagentBrowser.bookmarks.add({ title: 'Kept', url }), home);
      await run.open(`${base}/cookie`);
      await until(run.list, s => s.tabs.some(tab => tab.url === `${base}/cookie` && !tab.loading), 'the cookie page');
      const cookies = () => run.app.evaluate(async ({ session }) => (await session.fromPartition('persist:tagent-browser').cookies.get({ name: 'kept' })).length);
      assert.equal(await cookies(), 1);
      await run.open('tagent-browser://history');
      const history = 'tagent-browser://history/';
      await until(() => run.inPage(history, "document.getElementById('clearHistory') ? 'ready' : ''"), value => value === 'ready', 'the history page');
      await run.inPage(history, "document.getElementById('clearHistory').click()");
      await until(() => run.inPage(history, "document.querySelectorAll('.clearKind').length"), n => n === 4, 'the dialog');
      await run.inPage(history, "document.querySelector('[data-kind=cookies] input').click(); document.querySelector('[data-kind=cache] input').click()");
      await sleep(400);
      await run.shot(history, 'clear-data.png');
      await run.inPage(history, "document.getElementById('confirmClear').click()");
      await until(cookies, n => n === 0, 'the cookie to go');
      assert.equal(fs.readFileSync(path.join(userData, 'bridge-pairing.json'), 'utf8'), '{"keep":true}');
      assert.equal((await run.ui.evaluate(url => window.tagentBrowser.bookmarks.state(url), home)).bookmarked, true);
      assert.ok(fs.existsSync(path.join(userData, 'site-permissions.json')));
      await until(() => run.inPage(history, "window.tagentBrowser.siteSettings ? 'has' : 'none'"), v => v === 'none', 'the history page has no site group');
    });

    await t.test('a web page gets no group for site settings or clearing', async () => {
      assert.equal(await run.inPage(home, 'typeof window.tagentBrowser'), 'undefined');
    });

    await run.app.close();
    run = await launch(userData, tls);
    await t.test('after a restart the certificate exception is forgotten and the saved permission stays', async () => {
      await until(run.list, s => s.tabs.some(tab => tab.url === tls), 'the https tab');
      await activate(tls);
      await until(() => run.inPage(tls, "document.getElementById('back') ? 'warning' : document.title"), value => value === 'warning', 'the warning again');
      // The tab restored from the session loads when it is shown.
      await activate(home);
      await until(() => run.inPage(home, 'document.title'), value => value === 'Site page', 'the page');
      assert.equal(await run.inPage(home, CAMERA), 'ok');
      assert.equal((await run.asked()).length, 0);
    });
  } finally {
    if (run) await run.app.close().catch(() => {});
    if (back) await close(back);
    await close(pages);
    await close(secure);
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('unsaved changes: closing a tab or a window, navigation and reload ask; Stay keeps the page, Leave goes', { timeout: 120000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-sites-leave-'));
  const pages = await listen(http.createServer(handler));
  const base = `http://127.0.0.1:${pages.address().port}`;
  try {
    const harness = path.join(__dirname, 'fixtures', 'browser-app-leave');
    const output = await new Promise(resolve => {
      childProcess.execFile(ELECTRON, [harness], { timeout: 60000, env: { ...process.env, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_START_URL: `${base}/`, TA_LEAVE_BASE: base } },
        (_error, stdout) => resolve(stdout));
    });
    const line = output.split('\n').find(item => item.startsWith('RESULT '));
    assert.ok(line, `no result: ${output.slice(-2000)}`);
    assert.deepEqual(JSON.parse(line.slice(7)), {
      question: { message: 'Leave site?', detail: 'Changes you made may not be saved.', buttons: ['Stay', 'Leave'], defaultId: 0 },
      stayOnClose: true, stayOnNavigation: true, leaveOnClose: true, noQuestionWithoutHandler: true, stayOnWindowClose: true, leaveOnWindowClose: true,
    });
  } finally {
    await close(pages);
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

test('a tab a session holds gets nothing asked: no question, no remembered allow, no full screen, no way past a certificate warning', { timeout: 150000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const express = require('express');
  const { createBrowserPairRouter } = require('../routes/browser-ext');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-sites-agent-'));
  const userData = path.join(temp, 'profile');
  const dataHome = path.join(temp, 'home');
  fs.mkdirSync(userData);
  fs.mkdirSync(dataHome);
  childProcess.execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(temp, 'key.pem'), '-out', path.join(temp, 'cert.pem'), '-days', '2', '-subj', '/CN=localhost'], { stdio: 'ignore' });
  const pages = await listen(http.createServer(handler));
  const secure = await listen(https.createServer({ key: fs.readFileSync(path.join(temp, 'key.pem')), cert: fs.readFileSync(path.join(temp, 'cert.pem')) }, handler));
  const base = `http://127.0.0.1:${pages.address().port}`;
  const home = `${base}/`;
  const tls = `https://127.0.0.1:${secure.address().port}/`;
  fs.writeFileSync(path.join(userData, 'site-permissions.json'), JSON.stringify({ version: 1, sites: { [base]: { camera: 'allow', 'open-external:mailto': 'allow' } } }));
  const holder = {};
  const web = express();
  web.use('/api/browser-ext/pair', createBrowserPairRouter({ bridge: () => holder.bridge, isLocal: () => true }));
  const server = await bridgeServer({ app: web, db: memoryDb(), bridgeOptions: { pairingDir: dataHome, rulesFor: () => [], engine: () => ({ instance_id: 'eng-test', name: 'T-Test' }), describeSession: () => ({ name: 'Claude', task_title: 'Job', agent: 'claude' }) } });
  holder.bridge = server.bridge;
  fs.writeFileSync(path.join(dataHome, 'app.json'), JSON.stringify({ url: server.base }));
  const command = (method, params = {}) => server.bridge.command(method, params, { context: { task_id: 7, terminal_id: 'term-s' } });
  let run;
  try {
    run = await launch(userData, '', { TAGENT_HOME: dataHome, TAGENT_BROWSER_BRIDGE: '1' });
    server.bridge.createAppPairingFile();
    await waitFor(() => server.bridge.status().browsers.some(b => b.online), { timeoutMs: 30000 });
    const tabId = (await command('tabs.open', { url: home })).tab.tab_id;
    await command('tabs.activate', { tab_id: tabId });
    await run.ui.waitForSelector('#sessionBanner');
    assert.equal(await run.inPage(home, CAMERA), 'NotAllowedError', 'a remembered Always allow does not apply');
    assert.equal(await run.inPage(home, "navigator.permissions.query({ name: 'camera' }).then(p => p.state)"), 'denied');
    assert.notEqual(await run.inPage(home, "document.documentElement.requestFullscreen().then(() => 'ok', e => e.name)"), 'ok');
    assert.equal(await run.inPage(home, "Notification.requestPermission()"), 'denied');
    await run.inPage(home, "document.getElementById('mail').click()");
    await sleep(500);
    assert.deepEqual(await run.app.evaluate(() => globalThis.opened), []);
    assert.equal((await run.asked()).length, 0, 'no question is shown');
    await run.ui.click('#sessionPanelToggle');
    await run.ui.waitForSelector('#panelSession');
    await until(() => run.ui.textContent('#panelSteps'), text => text.includes('Refused: the page wanted to use your camera'), 'the note in the session panel');

    // The person takes over: the tab is theirs, the remembered choice applies.
    await run.ui.click('#takeOver');
    await run.ui.waitForSelector('#handBack');
    assert.equal(await run.inPage(home, CAMERA), 'ok');
    await run.ui.click('#handBack');
    await run.ui.waitForSelector('#takeOver');
    assert.equal(await run.inPage(home, CAMERA), 'NotAllowedError');

    const secureTab = (await command('tabs.open', { url: tls })).tab.tab_id;
    await command('tabs.activate', { tab_id: secureTab });
    await until(() => run.inPage(tls, "document.getElementById('back') ? 'warning' : ''"), value => value === 'warning', 'the warning on the session tab');
    assert.equal(await run.inPage(tls, "document.getElementById('proceed') ? 'offered' : 'none'"), 'none');
  } finally {
    if (run) await run.app.close().catch(() => {});
    await server.close();
    await close(pages);
    await close(secure);
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
