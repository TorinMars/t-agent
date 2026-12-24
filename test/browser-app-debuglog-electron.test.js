// The debug log in the real T-Agent Browser (apps/browser, Electron, headless): off by default and then nothing is installed or written; on, the
// passkey observer is in the page before a made-up extension replaces navigator.credentials, the page gets exactly what it would get without it,
// the lines are in the local files only (not in the diagnostics' waiting file) and switching off removes them. "The debug log" in
// docs/design/browser-app-diagnostics.md. All values are made up; no real authenticator is asked (the one call that reaches the browser's own
// names a site the page may not use, which is refused at once).
//   - needs a Mac and `cd apps/browser && npm install`; TA_SKIP_ELECTRON_BROWSER=1 skips it (an expensive test of scripts/test-manifest.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { uiWindow } = require('./helpers/browser-app');

const APP = path.join(__dirname, '..', 'apps', 'browser');
const ELECTRON = path.join(APP, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
const FIXTURE = path.join(__dirname, 'fixtures', 'browser-app-passkeys');
const PRINT = crypto.createHash('sha256').update('made-up-passkey-credential-id').digest('hex').slice(0, 8);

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

// A call of the page, with what came back described as words.
const call = (op, extra) => `navigator.credentials.${op}({ publicKey: Object.assign({ challenge: new Uint8Array(32).fill(7), rpId: 'localhost', rp: { id: 'localhost', name: 'x' },
    user: { id: new Uint8Array([1, 2, 3]), name: 'made-up-user', displayName: 'Made Up' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }] }, ${extra}) })
  .then(value => ({ ok: true, same: Boolean(window.__probe) && window.__probe.answers.includes(value) }), error => ({ ok: false, name: error.name }))`;

test('T-Agent Browser writes its debug log only while the person has it on', { timeout: 150000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const site = await new Promise(resolve => {
    const server = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><title>Passkeys</title><iframe srcdoc="<p>frame</p>"></iframe><script>console.warn("ta-page warning"); console.log("ta-page ordinary")</script>'); });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
  const page = `http://localhost:${site.address().port}/`;
  const temp = name => fs.mkdtempSync(path.join(os.tmpdir(), name));
  const dataHome = temp('ta-passkeys-home-');
  const userData = temp('ta-passkeys-profile-');
  fs.writeFileSync(path.join(userData, 'browser-settings.json'), JSON.stringify({ version: 1, extensions: { enabled: true } }));
  const logDir = path.join(userData, 'debug-log');
  const logFile = path.join(logDir, 'current.log');
  const read = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
  const log = () => read(path.join(logDir, 'previous.log')) + read(logFile);
  const passkeys = () => log().split('\n').filter(line => / webauthn /.test(line));
  const queue = () => read(path.join(userData, 'diagnostics-queue.json'));
  let app;
  try {
    app = await _electron.launch({
      executablePath: ELECTRON, args: [APP], timeout: 60000,
      env: { ...process.env, TAGENT_HOME: dataHome, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_EXTENSION_PICK: FIXTURE },
    });
    const ui = await uiWindow(app);
    // Runs `code` in the tab whose address starts with `prefix`; null while there is none or it is loading.
    const run = (prefix, code) => app.evaluate(async ({ webContents }, [start, script]) => {
      const found = webContents.getAllWebContents().find(c => !c.isDestroyed() && c.getURL().startsWith(start) && !c.isLoading());
      return found ? { value: await found.executeJavaScript(script, true) } : null;
    }, [prefix, code]);
    const inPage = async code => (await until(() => run(page, code), 'the page')).value;
    const reload = async () => {
      await inPage('window.__old = true');
      await run(page, 'location.reload()');
      await until(async () => { const found = await run(page, 'window.__old !== true && document.readyState === "complete"'); return found && found.value; }, 'the reload');
    };
    const settings = async code => (await until(() => run('tagent-browser://settings', code), 'the settings page')).value;
    await ui.evaluate(url => window.tagentBrowser.tabs.create(url), page);

    await t.test('off by default: nothing is written and the functions are the browser\'s own', async () => {
      assert.equal(await inPage("Object.getOwnPropertyDescriptor(navigator.credentials, 'get') === undefined && String(navigator.credentials.get).includes('[native code]')"), true);
      assert.deepEqual(await inPage(call('get', "{ rpId: 'other.example' }")), { ok: false, name: 'SecurityError' });
      await new Promise(resolve => setTimeout(resolve, 2000));
      assert.equal(fs.existsSync(logDir), false);
    });

    await ui.evaluate(() => window.tagentBrowser.extensions.loadUnpacked());
    await ui.evaluate(() => window.tagentBrowser.tabs.create('tagent-browser://settings/'));
    await settings("document.getElementById('debugLogRow').click()");
    await until(() => settings("document.querySelector('#debugLogRow input').checked"), 'the switch on');
    await until(async () => { await reload(); return inPage('Boolean(window.__probe)'); }, 'the extension in the page');

    await t.test('the observer is in the page before the extension replaces the functions', async () => {
      assert.equal(await inPage('window.__probe.observerFirst'), true);
    });

    await t.test('an answer of the extension reaches the page as it is and is written as the extension\'s', async () => {
      assert.deepEqual(await inPage(call('create', '{}')), { ok: true, same: true });
      assert.deepEqual(await inPage(call('get', "{ allowCredentials: [{ type: 'public-key', id: new TextEncoder().encode('made-up-passkey-credential-id') }] }")), { ok: true, same: true });
      assert.deepEqual(await inPage(call('get', '{ timeout: 2 }')), { ok: false, name: 'NotAllowedError' });
      const [created, used, refused] = await until(() => passkeys().length >= 3 && passkeys(), 'the lines');
      assert.match(created, new RegExp(`webauthn http://localhost create rpId=localhost .*by=extension -> ok id=${PRINT} `));
      assert.match(used, new RegExp(`get rpId=localhost allow=1 \\[${PRINT}\\] .*by=extension -> ok`));
      assert.match(refused, /by=extension -> NotAllowedError \(\d+ ms\) \| No passkey is saved for this site$/);
    });

    await t.test('a call the extension hands to the browser\'s own is written as one line, by the browser', async () => {
      const before = passkeys().length;
      assert.deepEqual(await inPage(call('get', "{ timeout: 1, rpId: 'other.example' }")), { ok: false, name: 'SecurityError' });
      await until(() => passkeys().length > before, 'the line');
      await new Promise(resolve => setTimeout(resolve, 2000));
      assert.equal(passkeys().length, before + 1);
      assert.match(passkeys()[before], /by=extension>browser -> SecurityError/);
      assert.doesNotMatch(log(), /made-up-user|Made Up|made-up-passkey/);
    });

    await t.test('a call from a sub-frame is not written', async () => {
      const before = passkeys().length;
      await inPage("document.querySelector('iframe').contentWindow.navigator.credentials.get({ publicKey: { challenge: new Uint8Array(16), rpId: 'other.example' } }).catch(() => 1)");
      await new Promise(resolve => setTimeout(resolve, 2000));
      assert.equal(passkeys().length, before);
    });

    await t.test('extension lines of every level, page warnings and main-process warnings are in the files and not in the upload queue', async () => {
      await app.evaluate(() => { console.warn('ta-main warning'); });
      const text = await until(() => { const found = log(); return /worker log/.test(found) && /worker info/.test(found) && /worker debug/.test(found) && /ta-page warning/.test(found) && /ta-main warning/.test(found) && found; }, 'the lines');
      assert.match(text, / ext-log T-Agent passkey test 1\.0\.0 info: ta-debuglog worker info\n/);
      assert.match(text, / page http:\/\/localhost warning: ta-page warning\n/);
      assert.match(text, / main warn: ta-main warning\n/);
      assert.match(text, /worker log token=<redacted>/);
      assert.doesNotMatch(text, /made-up-token-value|ta-page ordinary/);
      assert.match(text, / ext-life T-Agent passkey test 1\.0\.0 info: /);
      await new Promise(resolve => setTimeout(resolve, 2500)); // the waiting file is saved a moment later
      assert.doesNotMatch(queue(), /ta-debuglog|ta-page|ta-main|webauthn|rpId/);
      assert.equal(fs.statSync(logDir).mode & 0o777, 0o700);
      assert.equal(fs.statSync(logFile).mode & 0o777, 0o600);
    });

    // What Copy writes is checked in browser-app-debuglog.test.js with a stand-in. Here only that the button reaches the app, which holds what it
    // copies in memory (uiWindow): no test touches the computer's own. "Show in Finder" is not pressed.
    await t.test('the copy button is enabled and answers', async () => {
      assert.equal(await app.evaluate(() => globalThis.__taMemoryClipboard === true), true, 'the stand-in of uiWindow is in place');
      assert.equal(await settings("document.getElementById('copyDebugLog').disabled"), false);
      await settings("document.getElementById('copyDebugLog').click()");
      assert.equal(await until(() => settings("document.getElementById('debugLogCopied') && document.getElementById('debugLogCopied').textContent"), 'the answer'), 'Copied');
    });

    await t.test('switched off, the files are removed and a page opened afterwards has no observer', async () => {
      await settings("document.getElementById('debugLogRow').click()");
      await until(async () => !(await settings("document.querySelector('#debugLogRow input').checked")), 'the switch off');
      await until(() => !fs.existsSync(logDir), 'the files removed');
      await reload();
      assert.equal(await inPage('window.__probe.observerFirst'), false);
      await new Promise(resolve => setTimeout(resolve, 1500));
      assert.equal(fs.existsSync(logDir), false);
    });
  } finally {
    if (app) await app.close();
    await new Promise(resolve => site.close(resolve));
    for (const dir of [dataHome, userData]) fs.rmSync(dir, { recursive: true, force: true });
  }
});
