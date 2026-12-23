// The diagnostics of the real T-Agent Browser (apps/browser, Electron, headless): an extension that fails in its background and calls what the
// browser does not have, events made before the browser is paired and delivered after, a web page with a password that leaves no trace, and the
// switch on the Settings page. The engine side is a real bridge server with the store of services/browser-diag.js in a temporary folder.
// "Diagnostics" in docs/design/browser-app-diagnostics.md. All values are made up.
//   - needs a Mac and `cd apps/browser && npm install`; TA_SKIP_ELECTRON_BROWSER=1 skips it (an expensive test of scripts/test-manifest.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { bridgeServer, memoryDb } = require('./helpers/fake-browser-ext');
const { uiWindow } = require('./helpers/browser-app');
const { createBrowserDiagStore, createBrowserDiagService, register } = require('../services/browser-diag');

const APP = path.join(__dirname, '..', 'apps', 'browser');
const ELECTRON = path.join(APP, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
const FIXTURE = path.join(__dirname, 'fixtures', 'browser-app-diagnostics');

function skipReason() {
  if (process.env.TA_SKIP_ELECTRON_BROWSER === '1') return 'TA_SKIP_ELECTRON_BROWSER=1';
  if (process.platform !== 'darwin') return 'macOS only';
  if (!fs.existsSync(ELECTRON)) return 'Electron is not installed (cd apps/browser && npm install)';
  return '';
}

async function until(check, label, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}

const PAGE = `<!doctype html><title>Sign in</title><form action="/done" method="post"><input id="user" name="user"><input id="pass" type="password" name="pass"><button id="go">Sign in</button></form>
<script>console.error('web page line with webpage-secret-value');</script>`;

test('T-Agent Browser records its diagnostics and the engine gets each once', { timeout: 150000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const site = await new Promise(resolve => {
    const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(req.url === '/done' ? '<title>Done</title>' : PAGE); });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
  const temp = name => fs.mkdtempSync(path.join(os.tmpdir(), name));
  const dataHome = temp('ta-diag-electron-home-');
  const userData = temp('ta-diag-electron-profile-');
  fs.writeFileSync(path.join(userData, 'browser-settings.json'), JSON.stringify({ version: 1, extensions: { enabled: true } }));
  const express = require('express');
  const { createBrowserPairRouter } = require('../routes/browser-ext');
  const holder = {};
  const web = express();
  web.use('/api/browser-ext/pair', createBrowserPairRouter({ bridge: () => holder.bridge, isLocal: () => true }));
  const server = await bridgeServer({ app: web, db: memoryDb(), bridgeOptions: { pairingDir: dataHome, engine: () => ({ instance_id: 'eng-test', name: 'T-Test' }) } });
  holder.bridge = server.bridge;
  const store = createBrowserDiagStore({ dir: path.join(dataHome, 'browser-diag') });
  register(server.bridge, { service: () => createBrowserDiagService({ store, identity: () => ({ id: 'eng-test', name: 'T-Test' }) }) });
  fs.writeFileSync(path.join(dataHome, 'app.json'), JSON.stringify({ url: server.base }));
  const queueFile = path.join(userData, 'diagnostics-queue.json');
  const queued = () => { try { return JSON.parse(fs.readFileSync(queueFile, 'utf8')).queue.map(item => item.event); } catch { return []; } };
  const events = () => store.list({ limit: 1000 }).events;
  let app;
  try {
    app = await _electron.launch({
      executablePath: ELECTRON, args: [APP], timeout: 60000,
      env: { ...process.env, TAGENT_HOME: dataHome, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_BRIDGE: '1', TAGENT_BROWSER_EXTENSION_PICK: FIXTURE },
    });
    const ui = await uiWindow(app);
    const installed = await ui.evaluate(() => window.tagentBrowser.extensions.loadUnpacked());
    const extensionId = installed.state.extensions[0].id;
    const source = `extension:${extensionId}`;

    await t.test('before pairing the events wait in the profile, without the ordinary log lines, the address path or the mail address', async () => {
      const waiting = await until(() => { const found = queued(); return found.some(item => /boom/.test(item.message)) && found.some(item => item.api === 'chrome.tabs.create') && found.some(item => /reading 'open'/.test(item.message)) && found; }, 'the extension events');
      const text = JSON.stringify(waiting);
      assert.doesNotMatch(text, /plain log|info line|bob@|accounts\/list|abc123|somebody|notes\.txt/);
      assert.match(text, /ta-diag warning for <email> at https:\/\/bank\.example\.com/);
      const boom = waiting.find(item => /boom/.test(item.message));
      assert.deepEqual([boom.kind, boom.source, boom.level], ['ext-error', source, 'error']);
      assert.deepEqual(boom.ext, { id: extensionId, name: 'T-Agent diagnostics test', version: '1.2.3' });
      assert.ok(boom.versions.app && boom.versions.electron && boom.versions.chrome);
      assert.equal(events().length, 0);
    });

    await t.test('once paired each event arrives once, with the engine, and leaves the file', async () => {
      server.bridge.createAppPairingFile();
      await until(() => events().some(item => /boom/.test(item.message)) && queued().every(item => !/boom/.test(item.message)), 'the delivery', 60000);
      const all = events();
      assert.equal(new Set(all.map(item => item.id)).size, all.length);
      assert.equal(all.filter(item => /boom/.test(item.message)).length, 1);
      assert.ok(all.every(item => item.engine === 'eng-test' && item.engine_name === 'T-Test'));
      assert.ok(all.some(item => item.kind === 'ext-life' && item.message === 'background started' && item.source === source));
      assert.ok(all.some(item => item.kind === 'ext-api' && item.api === 'chrome.tabs.create' && item.source === source && item.shape.url === 'file'), JSON.stringify(all.filter(item => item.kind === 'ext-api')));
    });

    await t.test('a submitted password and the lines of a web page leave nothing', async () => {
      const base = `http://127.0.0.1:${site.address().port}`;
      await ui.evaluate(url => window.tagentBrowser.tabs.create(url), `${base}/`);
      await until(() => app.evaluate(async ({ webContents }, wanted) => {
        const found = webContents.getAllWebContents().find(c => c.getURL() === wanted && !c.isLoading());
        if (!found) return false;
        await found.executeJavaScript("document.getElementById('user').value='made-up-user'; document.getElementById('pass').value='hunter2-made-up'; document.getElementById('go').click()");
        return true;
      }, `${base}/`), 'the page');
      await new Promise(resolve => setTimeout(resolve, 3000));
      const text = JSON.stringify([events(), queued()]);
      assert.doesNotMatch(text, /hunter2|made-up-user|webpage-secret-value/);
    });

    await t.test('the switch on the Settings page stops the recording and removes the waiting file', async () => {
      await ui.evaluate(() => window.tagentBrowser.tabs.create('tagent-browser://settings/'));
      const run = code => app.evaluate(async ({ webContents }, script) => {
        const found = webContents.getAllWebContents().find(c => c.getURL().startsWith('tagent-browser://settings') && !c.isDestroyed());
        return found ? found.executeJavaScript(script) : null;
      }, code);
      const rowText = () => run("document.getElementById('diagnosticsRow') && document.getElementById('diagnosticsRow').textContent");
      assert.match(await until(rowText, 'the switch'), /being sent to the main engine/);
      await run("document.getElementById('diagnosticsRow').click()");
      await until(async () => /not recorded and not sent/.test(await rowText()), 'the switch off');
      assert.equal(fs.existsSync(queueFile), false);
      assert.equal(JSON.parse(fs.readFileSync(path.join(userData, 'browser-settings.json'), 'utf8')).diagnostics.enabled, false);
      const before = events().length;
      await app.evaluate(() => { process.emit('unhandledRejection', new Error('after the switch')); });
      await new Promise(resolve => setTimeout(resolve, 6000));
      assert.equal(events().length, before);
      assert.equal(fs.existsSync(queueFile), false);
    });
  } finally {
    if (app) await app.close();
    await server.close();
    await new Promise(resolve => site.close(resolve));
    for (const dir of [dataHome, userData]) fs.rmSync(dir, { recursive: true, force: true });
  }
});
