// Browser test of the T-Browser parts of the Browser extension's page (scripts/h5-shell/BrowserAppSettings.jsx, item 2.7 of t-browser's docs/design/browser-app.md), headless, routes mocked:
// the app not installed (plain text, no default choice, no profile card); installed but not paired ("Pair T-Browser" writes the pairing file, the page notices the new app row;
// the typed code as the fallback); the paired rows with their kind and online state next to the Chrome extension's; the default choice as radios saved at once (PUT /default,
// "Newest" sends null) and rolled back on a failure; the profile card; an older server (404) shows nothing; the Chinese page; nothing wider than the screen.
// The profile card says where the app is installed and updated from, with the link, in English and Chinese; nothing about updates comes from the server.
// With SHOT_DIR set it also writes real-size screenshots (computer 1280x800, phone 390x844, dark).
const { chromium } = require('playwright');
const { held } = require('./h5-press-helper.cjs');
const { addShell } = require('./h5-shell-test-script.cjs');
const { openPluginPage } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, '');
const PROFILE = '/Users/t/Library/Application Support/T-Agent Browser/Default';
const CHROME = { browser_id: 'br_ext', kind: 'extension', name: 'Chrome on macOS', version: '1.0.0', online: true, active: false, browser: { name: 'Chrome' }, last_seen_at: '2026-12-20T10:00:00.000Z' };
const APP = { browser_id: 'br_app', kind: 'app', name: 'T-Browser', version: '0.1.0', online: true, active: true, last_seen_at: '2026-12-21T09:00:00.000Z' };

async function openPage(browser, { supported = true, installed = true, browsers = [], defaultKind = null, zh = false, viewport = { width: 390, height: 844 }, failDefault = false, remoteAccess = null, computers = null, defaultComputer = null } = {}) {
  const page = await browser.newPage({ viewport, hasTouch: viewport.width < 600, ...(process.env.PRESS_SHOTS ? { deviceScaleFactor: 3 } : {}) });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://app.test/', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('http://app.test/');
  await page.addStyleTag({ content: fs.readFileSync(path.join(root, 'public/css/h5.css'), 'utf8') });
  if (zh) {
    await page.evaluate(() => localStorage.setItem('ta-lang', 'zh'));
    for (const file of ['local-keys.js', 'i18n.js', 'i18n-zh-ui.js', 'i18n-zh-server.js']) await page.addScriptTag({ content: fs.readFileSync(path.join(root, 'public/js', file), 'utf8') });
  }
  await page.evaluate(({ supported, installed, browsers, defaultKind, PROFILE, failDefault, remoteAccess, computers, defaultComputer }) => {
    window.calls = [];
    window.ext = { supported, installed, browsers, defaultKind, files: 0, codes: 0, remoteAccess, computers, defaultComputer };
    window.fetch = async (url, options = {}) => {
      const method = options.method || 'GET';
      const body = options.body ? JSON.parse(options.body) : undefined;
      calls.push({ method, url, body });
      const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
      if (url.startsWith('/api/browser-ext')) {
        if (!ext.supported) return new Response('Not found', { status: 404 });
        if (url === '/api/browser-ext' && method === 'GET') {
          return reply({ protocol: 1, connected: ext.browsers.some(item => item.online), browsers: ext.browsers, default_kind: ext.defaultKind, extension_dir: '/x/extensions/chrome', extension_present: true, server_url: 'http://127.0.0.1:3000', app_installed: ext.installed, app_profile_dir: ext.installed ? PROFILE : '',
            ...(ext.remoteAccess ? { remote_access: ext.remoteAccess } : {}), ...(ext.defaultComputer ? { default_computer: ext.defaultComputer } : {}) });
        }
        if (url === '/api/browser-ext/app-pairing-file' && method === 'POST') { ext.files += 1; return reply({ written: true, expires_at: new Date(Date.now() + 300000).toISOString(), expires_in_seconds: 300 }); }
        if (url === '/api/browser-ext/pair-code' && method === 'POST') { ext.codes += 1; return reply({ code: 'WXYZ2345', expires_at: new Date(Date.now() + 300000).toISOString(), expires_in_seconds: 300 }); }
        if (url === '/api/browser-ext/linked' && method === 'GET') return ext.computers ? reply({ computers: ext.computers }) : new Response('Not found', { status: 404 });
        if (url === '/api/browser-ext/remote-access' && method === 'PUT') { ext.remoteAccess = { ...ext.remoteAccess, enabled: body.enabled }; return reply(ext.remoteAccess); }
        if (url === '/api/browser-ext/default' && method === 'PUT') {
          if (failDefault) return reply({ error: 'BAD_PARAMS', message: 'default must be one of extension, app or null' }, 400);
          ext.defaultKind = body.default === 'linked' ? null : body.default;
          ext.defaultComputer = body.default === 'linked' ? { instance_id: body.computer, name: ext.computers.find(item => item.instance_id === body.computer).computer } : null;
          return reply({ default: body.default });
        }
      }
      if (url === '/api/agent-skills/wanted') return reply({ configured: false, skills: {}, last: {}, applied_at: null });
      if (url === '/api/remote-servers') return reply([]);
      return new Response('Not found', { status: 404 });
    };
  }, { supported, installed, browsers, defaultKind, PROFILE, failDefault, remoteAccess, computers, defaultComputer });
  await addShell(page);
  await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  const calls = filter => page.evaluate(match => window.calls.filter(call => call.url.startsWith('/api/browser-ext') && (!match || `${call.method} ${call.url}` === match)), filter || null);
  const open = () => openPluginPage(page, 'feature:browser');
  return { page, errors, calls, open };
}

async function assertFits(page, label) {
  const outside = await page.evaluate(() => [...document.querySelectorAll('#h5-sec-browser-app *, #h5-sec-browser-app-default *, #h5-sec-browser-app-profile *, #h5-sec-browser-app-remote *')].filter(el => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && (box.right > document.documentElement.clientWidth + 0.5 || box.left < -0.5);
  }).map(el => el.id || el.className));
  assert.deepEqual(outside, [], `${label}: nothing is wider than the screen`);
}

const shot = async (page, name, section = 'h5-sec-browser-app') => {
  if (!process.env.SHOT_DIR) return;
  await page.evaluate(id => { const node = document.getElementById(id); if (node) node.scrollIntoView({ block: 'start' }); }, section);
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
      assert.equal(await page.locator('#h5-browser-app-empty').textContent(), 'T-Browser is not installed on this computer.');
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
      assert.equal(await page.locator('#h5-browser-app-empty').textContent(), 'T-Browser is not paired yet.');
      await page.click('#h5-browser-app-pair-button');
      await page.locator('#h5-browser-app-file-note').waitFor();
      assert.match(await page.locator('#h5-browser-app-file-note').textContent(), /^Open T-Browser now\. It pairs by itself\. Valid for [45]:\d\d$/);
      assert.equal((await calls('POST /api/browser-ext/app-pairing-file')).length, 1);
      assert.equal(await page.locator('#h5-browser-app-code').count(), 0, 'the code is never shown for the file');
      await page.evaluate(app => { window.ext.browsers.push(app); }, APP);
      await page.locator('#h5-browser-app-paired').waitFor({ timeout: 8000 });
      assert.equal(await page.locator('#h5-browser-app-paired').textContent(), 'Paired: T-Browser');
      const row = page.locator('#h5-browser-app-list .h5-browser-row');
      assert.equal(await row.locator('.h5-browser-kind').textContent(), 'T-Browser');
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
      assert.deepEqual(await page.locator('#h5-browser-app-default-group label').allTextContents(), ['Chrome extension', 'T-Browser', 'The newest one that connectedThe default: the browser of this computer that connected last.']);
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
      assert.equal(await page.locator('#h5-browser-app-source').textContent(), 'T-Browser is installed and updated from its own repository: https://github.com/TorinMars/t-browser');
      assert.equal(await page.locator('#h5-browser-app-source a').getAttribute('href'), 'https://github.com/TorinMars/t-browser');
      await assertFits(page, 'default');
      await shot(page, 'browser-settings-2-7-phone.png');
      // A held press tints MUI's Link (the theme gives every one the PRESS tint).
      const link = await held(page, page.locator('#h5-browser-app-source a'), 'mui-link');
      assert.match(link.down, /linear-gradient/, 'a Link tints while held');
      assert.equal(link.up, 'none');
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
    // Another computer's browser. The browser computer: the switch, saved at once, and who used it last.
    for (const zh of [false, true]) {
      const { page, errors, calls, open } = await openPage(browser, { browsers: [APP], zh, remoteAccess: { enabled: false, last_use: { computer: 'TM1', session: 'invoices', at: Date.now() - 3 * 60000 } } });
      await open();
      const toggle = page.locator('#h5-browser-remote-switch');
      await toggle.waitFor();
      assert.equal(await toggle.isChecked(), false);
      assert.equal(await page.locator('#h5-browser-remote-last').count(), 0, 'no last use while off');
      await shot(page, `remote-switch-off${zh ? '-zh' : ''}.png`, 'h5-sec-browser-app-remote');
      await page.locator('#h5-browser-remote-row').click();
      await page.locator('#h5-browser-remote-last').waitFor();
      assert.equal(await toggle.isChecked(), true);
      assert.deepEqual((await calls('PUT /api/browser-ext/remote-access')).map(call => call.body), [{ enabled: true }]);
      assert.match(await page.locator('#h5-browser-remote-last').textContent(), zh ? /TM1.*invoices.*3 \u5206\u949f\u524d/ : /^Last used: TM1 · session “invoices” · 3 minutes ago$/);
      await assertFits(page, 'switch');
      await shot(page, `remote-switch-on${zh ? '-zh' : ''}.png`, 'h5-sec-browser-app-remote');
      assert.deepEqual(errors, []);
      await page.close();
    }
    // The session computer: the linked computers' browsers as further radios.
    {
      const computers = [
        { instance_id: 'i-k01', computer: 'K01', state: 'online', browsers: [] },
        { instance_id: 'i-b2', computer: 'B02', state: 'not_allowed', browsers: [] },
        { instance_id: 'i-old', computer: 'OLD1', state: 'older', browsers: [] },
      ];
      const { page, errors, calls, open } = await openPage(browser, { browsers: [CHROME], installed: false, computers });
      await open();
      await page.locator('#h5-browser-app-default-group label[data-choice="linked:i-k01"]').waitFor();
      const row = value => page.locator(`#h5-browser-app-default-group label[data-choice="${value}"]`);
      assert.equal(await row('linked:i-k01').textContent(), 'T-Browser on K01Online');
      assert.equal(await row('linked:i-b2').textContent(), 'T-Browser on B02Not allowed on B02');
      assert.equal(await row('linked:i-b2').locator('input').isDisabled(), true);
      assert.match(await page.locator('#h5-sec-browser-app-default').textContent(), /OLD1 runs an older version/);
      assert.equal(await page.locator('#h5-browser-app-default-across').count(), 0);
      await row('linked:i-k01').click();
      await page.locator('#h5-browser-app-default-across').waitFor();
      assert.deepEqual((await calls('PUT /api/browser-ext/default')).map(call => call.body), [{ default: 'linked', computer: 'i-k01' }]);
      assert.equal(await row('linked:i-k01').locator('input').isChecked(), true);
      await assertFits(page, 'linked');
      await shot(page, 'remote-choose.png', 'h5-sec-browser-app-default');
      assert.deepEqual(errors, []);
      await page.close();
    }
    // The chosen computer cannot be reached.
    {
      const { page, errors, open } = await openPage(browser, { browsers: [CHROME], computers: [], defaultComputer: { instance_id: 'i-k01', name: 'K01' } });
      await open();
      await page.locator('#h5-browser-app-default-unreachable').waitFor();
      assert.match(await page.locator('#h5-browser-app-default-unreachable').textContent(), /^K01 cannot be reached\..*no other browser is used\.$/);
      await assertFits(page, 'unreachable');
      await shot(page, 'remote-unreachable.png', 'h5-sec-browser-app-default');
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
      assert.equal(await zh.page.locator('#h5-sec-browser-app-title').textContent(), await zhText('T-Browser'));
      assert.equal(await zh.page.locator('#h5-sec-browser-app-default-title').textContent(), '\u667a\u80fd\u4f53\u4f1a\u8bdd\u4f7f\u7528');
      assert.equal(await zh.page.locator('#h5-browser-app-pair-button').textContent(), await zhText('Pair T-Browser'));
      assert.equal(await zh.page.locator('#h5-browser-app-list .h5-browser-kind').textContent(), await zhText('T-Browser'));
      assert.equal(await zh.page.locator('#h5-browser-list .h5-browser-kind').textContent(), 'Chrome \u6269\u5c55');
      assert.match(await zh.page.locator('#h5-browser-app-source').textContent(), /[\u4e00-\u9fff].*https:\/\/github\.com\/TorinMars\/t-browser$/);
      await assertFits(zh.page, 'zh');
      assert.deepEqual([...errors, ...zh.errors], []);
      await zh.page.close();
    }
    console.log('h5 browser app settings: ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
