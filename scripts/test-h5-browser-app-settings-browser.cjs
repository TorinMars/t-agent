// Browser test of the T-Agent Browser parts of the Browser extension's page (scripts/h5-shell/BrowserAppSettings.jsx, item 2.7 of docs/design/browser-app.md), headless, routes mocked:
// the app not installed (plain text, no default choice, no profile card); installed but not paired ("Pair T-Agent Browser" writes the pairing file, the page notices the new app row;
// the typed code as the fallback); the paired rows with their kind and online state next to the Chrome extension's; the default choice as radios saved at once (PUT /default,
// "Newest" sends null) and rolled back on a failure; the profile card; an older server (404) shows nothing; the Chinese page; nothing wider than the screen.
// The line of the automatic rebuild after an update (`app_update`) on the profile card: each state, the command after a failure, English and Chinese.
// With SHOT_DIR set it also writes real-size screenshots (computer 1280x800, phone 390x844, dark).
const { chromium } = require('playwright');
const { addShell } = require('./h5-shell-test-script.cjs');
const { openPluginPage } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, '');
const PROFILE = '/Users/t/Library/Application Support/T-Agent Browser/Default';
const CHROME = { browser_id: 'br_ext', kind: 'extension', name: 'Chrome on macOS', version: '1.0.0', online: true, active: false, browser: { name: 'Chrome' }, last_seen_at: '2026-12-20T10:00:00.000Z' };
const APP = { browser_id: 'br_app', kind: 'app', name: 'T-Agent Browser', version: '0.1.0', online: true, active: true, last_seen_at: '2026-12-21T09:00:00.000Z' };

async function openPage(browser, { update = null, supported = true, installed = true, browsers = [], defaultKind = null, zh = false, viewport = { width: 390, height: 844 }, failDefault = false } = {}) {
  const page = await browser.newPage({ viewport, hasTouch: viewport.width < 600 });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://app.test/', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('http://app.test/');
  await page.addStyleTag({ content: fs.readFileSync(path.join(root, 'public/css/h5.css'), 'utf8') });
  if (zh) {
    await page.evaluate(() => localStorage.setItem('ta-lang', 'zh'));
    for (const file of ['local-keys.js', 'i18n.js', 'i18n-zh-ui.js', 'i18n-zh-server.js']) await page.addScriptTag({ content: fs.readFileSync(path.join(root, 'public/js', file), 'utf8') });
  }
  await page.evaluate(({ supported, installed, browsers, defaultKind, PROFILE, failDefault, update }) => {
    window.calls = [];
    window.ext = { supported, installed, browsers, defaultKind, update, files: 0, codes: 0 };
    window.fetch = async (url, options = {}) => {
      const method = options.method || 'GET';
      const body = options.body ? JSON.parse(options.body) : undefined;
      calls.push({ method, url, body });
      const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
      if (url.startsWith('/api/browser-ext')) {
        if (!ext.supported) return new Response('Not found', { status: 404 });
        if (url === '/api/browser-ext' && method === 'GET') {
          return reply({ protocol: 1, connected: ext.browsers.some(item => item.online), browsers: ext.browsers, default_kind: ext.defaultKind, extension_dir: '/x/extensions/chrome', extension_present: true, server_url: 'http://127.0.0.1:3000', app_installed: ext.installed, app_profile_dir: ext.installed ? PROFILE : '', app_update: ext.update });
        }
        if (url === '/api/browser-ext/app-pairing-file' && method === 'POST') { ext.files += 1; return reply({ written: true, expires_at: new Date(Date.now() + 300000).toISOString(), expires_in_seconds: 300 }); }
        if (url === '/api/browser-ext/pair-code' && method === 'POST') { ext.codes += 1; return reply({ code: 'WXYZ2345', expires_at: new Date(Date.now() + 300000).toISOString(), expires_in_seconds: 300 }); }
        if (url === '/api/browser-ext/default' && method === 'PUT') {
          if (failDefault) return reply({ error: 'BAD_PARAMS', message: 'default must be one of extension, app or null' }, 400);
          ext.defaultKind = body.default; return reply({ default: body.default });
        }
      }
      if (url === '/api/agent-skills/wanted') return reply({ configured: false, skills: {}, last: {}, applied_at: null });
      if (url === '/api/remote-servers') return reply([]);
      return new Response('Not found', { status: 404 });
    };
  }, { supported, installed, browsers, defaultKind, PROFILE, failDefault, update });
  await addShell(page);
  await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  const calls = filter => page.evaluate(match => window.calls.filter(call => call.url.startsWith('/api/browser-ext') && (!match || `${call.method} ${call.url}` === match)), filter || null);
  const open = () => openPluginPage(page, 'feature:browser');
  return { page, errors, calls, open };
}

async function assertFits(page, label) {
  const outside = await page.evaluate(() => [...document.querySelectorAll('#h5-sec-browser-app *, #h5-sec-browser-app-default *, #h5-sec-browser-app-profile *')].filter(el => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && (box.right > document.documentElement.clientWidth + 0.5 || box.left < -0.5);
  }).map(el => el.id || el.className));
  assert.deepEqual(outside, [], `${label}: nothing is wider than the screen`);
}

const shot = async (page, name) => {
  if (!process.env.SHOT_DIR) return;
  await page.evaluate(() => { const node = document.getElementById('h5-sec-browser-app'); if (node) node.scrollIntoView({ block: 'start' }); });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(process.env.SHOT_DIR, name) });
};

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // Not installed: plain text only.
    {
      const { page, errors, open } = await openPage(browser, { installed: false, browsers: [CHROME] });
      await open();
      await page.locator('#h5-browser-app-empty').waitFor();
      assert.equal(await page.locator('#h5-browser-app-empty').textContent(), 'T-Agent Browser is not installed on this computer.');
      assert.equal(await page.locator('#h5-browser-app-pair-button').count(), 0, 'nothing to pair');
      assert.equal(await page.locator('#h5-sec-browser-app-default').count(), 0);
      assert.equal(await page.locator('#h5-sec-browser-app-profile').count(), 0);
      assert.equal(await page.locator('#h5-browser-list .h5-browser-kind').textContent(), 'Chrome extension', 'the extension row says its kind');
      assert.equal(await page.locator('#h5-browser-app-list').count(), 0, 'the extension is not in the app list');
      await assertFits(page, 'not installed');
      assert.deepEqual(errors, []);
      await page.close();
    }

    // Installed, not paired: the pairing file, then the app appears.
    {
      const { page, errors, calls, open } = await openPage(browser, { browsers: [CHROME] });
      await open();
      await page.locator('#h5-browser-app-empty').waitFor();
      assert.equal(await page.locator('#h5-browser-app-empty').textContent(), 'T-Agent Browser is not paired yet.');
      await page.click('#h5-browser-app-pair-button');
      await page.locator('#h5-browser-app-file-note').waitFor();
      assert.match(await page.locator('#h5-browser-app-file-note').textContent(), /^Open T-Agent Browser now\. It pairs by itself\. Valid for [45]:\d\d$/);
      assert.equal((await calls('POST /api/browser-ext/app-pairing-file')).length, 1);
      assert.equal(await page.locator('#h5-browser-app-code').count(), 0, 'the code is never shown for the file');
      await page.evaluate(app => { window.ext.browsers.push(app); }, APP);
      await page.locator('#h5-browser-app-paired').waitFor({ timeout: 8000 });
      assert.equal(await page.locator('#h5-browser-app-paired').textContent(), 'Paired: T-Agent Browser');
      const row = page.locator('#h5-browser-app-list .h5-browser-row');
      assert.equal(await row.locator('.h5-browser-kind').textContent(), 'T-Agent Browser');
      assert.equal(await row.locator('.h5-browser-state').textContent(), 'Online');
      assert.equal(await row.locator('.h5-browser-detail').textContent(), 'Version 0.1.0 · Connected now');
      assert.equal(await row.locator('.h5-browser-update-note').count(), 0, 'no extension update note for the app');
      // The typed code is the fallback.
      await page.click('#h5-browser-app-code-button');
      await page.locator('#h5-browser-app-code').waitFor();
      assert.equal(await page.locator('#h5-browser-app-code').textContent(), 'WXYZ 2345');
      assert.deepEqual((await calls('POST /api/browser-ext/pair-code')).map(call => call.body), [{ kind: 'app' }]);
      await assertFits(page, 'paired');
      assert.deepEqual(errors, []);
      await page.close();
    }

    // The default choice: radios saved at once.
    {
      const { page, errors, calls, open } = await openPage(browser, { browsers: [CHROME, APP], defaultKind: 'extension' });
      await open();
      await page.locator('#h5-browser-app-default-group').waitFor();
      const checked = () => page.evaluate(() => [...document.querySelectorAll('#h5-browser-app-default-group input')].find(input => input.checked).closest('label').dataset.choice);
      assert.equal(await checked(), 'extension');
      assert.deepEqual(await page.locator('#h5-browser-app-default-group label').allTextContents(), ['Chrome extension', 'T-Agent Browser', 'The newest one that connectedThe default: the browser that connected last.']);
      await page.locator('#h5-browser-app-default-group label[data-choice="app"]').click();
      await page.waitForFunction(() => window.ext.defaultKind === 'app');
      await page.locator('#h5-browser-app-default-feedback').getByText('Saved').waitFor();
      await page.locator('#h5-browser-app-default-group label[data-choice="newest"]').click();
      await page.waitForFunction(() => window.ext.defaultKind === null);
      assert.deepEqual((await calls('PUT /api/browser-ext/default')).map(call => call.body), [{ default: 'app' }, { default: null }]);
      assert.equal(await checked(), 'newest');
      // The card of the app: the profile folder as it is, that it stays here.
      assert.equal(await page.locator('#h5-browser-app-profile-dir').textContent(), PROFILE);
      assert.match(await page.locator('#h5-sec-browser-app-profile').textContent(), /stay on this computer/);
      await assertFits(page, 'default');
      await shot(page, 'browser-settings-2-7-phone.png');
      assert.deepEqual(errors, []);
      await page.close();
    }
    // A failed save goes back to the old choice.
    {
      const { page, errors, open } = await openPage(browser, { browsers: [APP], defaultKind: 'app', failDefault: true });
      await open();
      await page.locator('#h5-browser-app-default-group').waitFor();
      await page.locator('#h5-browser-app-default-group label[data-choice="extension"]').click();
      await page.locator('#h5-browser-app-default-feedback').getByText(/^Failed:/).waitFor();
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('#h5-browser-app-default-group input')].find(input => input.checked).closest('label').dataset.choice), 'app');
      assert.deepEqual(errors, []);
      await page.close();
    }
    // An older server: nothing.
    {
      const { page, errors, calls, open } = await openPage(browser, { supported: false });
      await open();
      await page.waitForFunction(() => window.calls.some(call => call.url === '/api/browser-ext'));
      await page.waitForFunction(() => document.getElementById('h5-browser-app') && document.getElementById('h5-browser-app').hidden);
      assert.equal(await page.locator('#h5-sec-browser-app, #h5-sec-browser-app-default, #h5-sec-browser-app-profile').count(), 0);
      assert.ok((await calls()).length >= 1);
      assert.deepEqual(errors, []);
      await page.close();
    }
    // A computer-size screenshot (and the Chinese page).
    {
      const { page, errors, open } = await openPage(browser, { browsers: [CHROME, APP], defaultKind: 'app', viewport: { width: 1280, height: 800 } });
      await open();
      await page.locator('#h5-browser-app-default-group').waitFor();
      await shot(page, 'browser-settings-2-7-computer.png');
      await page.close();
      const zh = await openPage(browser, { browsers: [CHROME, APP], defaultKind: 'app', zh: true });
      await zh.open();
      await zh.page.locator('#h5-browser-app-default-group').waitFor();
      const zhText = english => zh.page.evaluate(text => I18n.t(text), english);
      assert.equal(await zh.page.locator('#h5-sec-browser-app-title').textContent(), await zhText('T-Agent Browser'));
      assert.equal(await zh.page.locator('#h5-sec-browser-app-default-title').textContent(), '\u667a\u80fd\u4f53\u4f1a\u8bdd\u4f7f\u7528');
      assert.equal(await zh.page.locator('#h5-browser-app-pair-button').textContent(), await zhText('Pair T-Agent Browser'));
      assert.equal(await zh.page.locator('#h5-browser-app-list .h5-browser-kind').textContent(), await zhText('T-Agent Browser'));
      assert.equal(await zh.page.locator('#h5-browser-list .h5-browser-kind').textContent(), 'Chrome \u6269\u5c55');
      await assertFits(zh.page, 'zh');
      assert.deepEqual([...errors, ...zh.errors], []);
      await zh.page.close();
    }
    // The automatic rebuild after an update: one line on the app card, per state.
    {
      const at = '2026-12-23T08:30:00.000Z';
      const failed = { state: 'failed', at, reason: 'The build took longer than 20 minutes', install_dir: '/Users/t/.t-agent/app' };
      const states = [
        ['waiting', { state: 'waiting', at }, 'Building the new version\u2026'],
        ['fetching', { state: 'fetching', at }, 'Getting the app\u2019s source\u2026'],
        ['waiting', { state: 'waiting', at, reason: 'The source of the browser app could not be downloaded', retry_at: '2026-12-23T08:31:00.000Z' }, 'The source of the browser app could not be downloaded \u00b7 Next try: '],
        ['installing_tools', { state: 'installing_tools', at }, 'Getting the build tools\u2026'],
        ['building', { state: 'building', at }, 'Building the new version\u2026'],
        ['ready', { state: 'ready', at }, 'The new version is ready. It is installed when T-Agent Browser is closed.'],
        ['installing', { state: 'installing', at, step: 'copying', percent: 40 }, 'Installing the new version: Copying (40%)'],
        ['installing', { state: 'installing', at, step: 'restarting', percent: 100 }, 'Installing the new version: Restarting'],
        ['updated', { state: 'updated', at }, 'Updated to the new version'],
        ['failed', failed, 'Could not update the app: The build took longer than 20 minutes'],
      ];
      for (const zh of [false, true]) {
        for (const [name, update, text] of states) {
          for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
            const { page, errors, open } = await openPage(browser, { browsers: [APP], update, zh, viewport });
            await open();
            await page.locator('#h5-browser-app-update').waitFor();
            const shown = await page.locator('#h5-browser-app-update-text').textContent();
            if (zh) assert.match(shown, /[\u4e00-\u9fff]/, `${name}: Chinese`);
            else assert.ok(shown.startsWith(text), `${name}: ${shown}`);
            assert.equal(await page.locator('#h5-browser-app-update-command').count(), name === 'failed' ? 1 : 0);
            if (name === 'failed') assert.equal(await page.locator('#h5-browser-app-update-command').textContent(), 'cd /Users/t/.t-agent/app && npm run build:browser-app -- --install');
            await assertFits(page, `${name} ${viewport.width}`);
            if (process.env.SHOT_DIR) {
              await page.locator('#h5-sec-browser-app-profile').scrollIntoViewIfNeeded();
              await page.waitForTimeout(250);
              await page.screenshot({ path: path.join(process.env.SHOT_DIR, `browser-update-${name}-${zh ? 'zh' : 'en'}-${viewport.width}.png`) });
            }
            assert.deepEqual(errors, []);
            await page.close();
          }
        }
      }
      // The longest reason at 360px: it wraps inside the card, and the command box and its Copy button stay on it, below the line.
      for (const zh of [false, true]) {
        const long = { state: 'failed', at, install_dir: '/Users/a-rather-long-account-name/.t-agent/installations/t-agent-application', reason: 'The new build is not signed like the installed app (the local signing key could not be used by the service), so it was not installed. Run npm run build:browser-app -- --install in a terminal once' };
        const { page, errors, open } = await openPage(browser, { browsers: [APP], update: long, zh, viewport: { width: 360, height: 780 } });
        await open();
        await page.locator('#h5-browser-app-update-command').waitFor();
        const boxes = await page.evaluate(() => {
          const rect = id => document.getElementById(id).getBoundingClientRect().toJSON();
          return { card: rect('h5-sec-browser-app-profile'), text: rect('h5-browser-app-update-text'), command: rect('h5-browser-app-update-command'), copy: rect('h5-browser-app-update-copy') };
        });
        for (const name of ['text', 'command', 'copy']) {
          assert.ok(boxes[name].left >= boxes.card.left && boxes[name].right <= boxes.card.right && boxes[name].bottom <= boxes.card.bottom, `${name} is on the card: ${JSON.stringify(boxes)}`);
        }
        assert.ok(boxes.command.top >= boxes.text.bottom, 'the command is below the reason');
        assert.ok(boxes.command.width >= 180, `the command box keeps a readable width: ${boxes.command.width}`);
        await assertFits(page, `long reason 360 ${zh ? 'zh' : 'en'}`);
        if (process.env.SHOT_DIR) {
          await page.locator('#h5-browser-app-update').scrollIntoViewIfNeeded();
          await page.waitForTimeout(250);
          await page.screenshot({ path: path.join(process.env.SHOT_DIR, `browser-update-failed-long-${zh ? 'zh' : 'en'}-360.png`) });
        }
        assert.deepEqual(errors, []);
        await page.close();
      }
      // No line when there is nothing to say, when the app is not installed, or from an older server; a state that changes is read again.
      for (const options of [{ update: { state: 'idle' } }, { update: null }, { update: { state: 'ready' }, installed: false }]) {
        const { page, open } = await openPage(browser, { browsers: [APP], ...options });
        await open();
        await page.locator('#h5-browser-app-default-group').waitFor();
        assert.equal(await page.locator('#h5-browser-app-update').count(), 0);
        await page.close();
      }
      const { page, open } = await openPage(browser, { browsers: [APP], update: { state: 'building' } });
      await open();
      await page.locator('#h5-browser-app-update[data-state="building"]').waitFor();
      await page.evaluate(() => { window.ext.update = { state: 'updated', at: new Date().toISOString() }; });
      await page.locator('#h5-browser-app-update[data-state="updated"]').waitFor({ timeout: 9000 });
      await page.close();
    }
    console.log('h5 browser app settings: ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
