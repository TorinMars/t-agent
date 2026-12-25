// Settings -> Plugin market -> the page of "Desktop window (macOS)" (scripts/h5-shell/AttentionWidgetSettings.jsx in PluginPage.jsx) in real Chromium, against a mocked
// /api/attention/widget/settings:
// - phone 390x844 (touch): nothing is read until the group opens; the switch echoes the server (on), the status says Running; turning it off sends
//   PUT { enabled: false } and shows Off; the language select sends PUT { language: 'zh' }; a refused PUT shows the error and what is in effect; while a
//   build runs the status says so and is read again until it ends; a last error is shown; everything fits the screen. The three window preferences
//   (shortcuts, fade when idle, working agents) echo the server and each one saves at once (PUT { hotkeys: false } ...); the login hint is shown.
// - computer 1440x900 (mouse): a Mac without the command line tools shows the xcode-select hint; another system shows "Not supported" with the
//   switch, the preferences and the select disabled; an older server (404) shows nothing; a server without the preferences shows the switch only.
// - phone 390x844 in Chinese: the texts are translated.
// H5_SHOT_DIR=<dir> saves screenshots (phones at 3x).
const { chromium } = require('playwright');
const { openGroup: openSettingsGroup, backToList, openPluginPage, closePluginPage } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const BASE_SETTING = { enabled: true, language: 'auto', hotkeys: true, dim_when_idle: true, show_activity: true, line_pass_through: true, clip_bubble: true, clip_active: true, platform_supported: true, swiftc: true, running: true, building: false, last_error: null };

async function openPage(browser, { wide = false, chinese = false, model }) {
  const context = await browser.newContext({ viewport: wide ? { width: 1440, height: 900 } : { width: 390, height: 844 }, ...(wide ? {} : { isMobile: true, hasTouch: true }), ...(SHOTS && !wide ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(language => {
    if (language) localStorage.setItem('ta-lang', language);
    window.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() { this.readyState = 3; } };
    window.WebSocket.OPEN = 1;
    window.EventSource = class extends EventTarget { constructor(url) { super(); this.url = url; } close() {} };
  }, chinese ? 'zh' : null);
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const method = request.method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname === '/api/attention/widget/settings/accessibility' && method === 'POST') { model.accessibility = (model.accessibility || 0) + 1; return json({ ok: true }); }
    if (pathname === '/api/attention/widget/settings') {
      model.calls.push(method === 'PUT' ? `PUT ${request.postData()}` : method);
      if (!model.setting) return json({ error: 'NOT_FOUND', message: 'Not found' }, 404);
      if (method === 'PUT') {
        if (model.failPut) { model.failPut = false; return json({ error: 'VALIDATION_FAILED', message: 'language must be one of: auto, en, zh' }, 400); }
        const body = JSON.parse(request.postData());
        Object.assign(model.setting, body);
        if (body.enabled === false) model.setting.running = false;
        if (body.enabled === true) { model.setting.running = false; model.setting.building = true; }
      } else if (model.setting.building && model.reads++ >= 1) { model.setting.building = false; model.setting.running = true; }
      return json({ ...model.setting });
    }
    if (pathname === '/api/remote-servers') return json([]);
    if (pathname === '/api/service-links') return json({ links: [], supported: true });
    if (pathname === '/api/tasks') return json([{ id: 1, title: 'Alpha', status: 'doing' }]);
    if (pathname === '/api/task-groups') return json([{ key: 'doing', name: 'Doing', sort_order: 1 }]);
    if (/^\/api\/tasks\/\d+\/terminals$/.test(pathname)) return json([]);
    if (pathname === '/auth/me') return json({ work_dir: null, effective_work_dir: '/Users/me/tasks' });
    if (pathname === '/api/attention' && method === 'GET') return json({ items: [], host: 'mac' });
    if (pathname === '/api/attention/plugins') return json({ listeners: [], notifiers: [] });
    // The desktop window is a built-in plugin of this engine (its page in the Plugin market).
    if (pathname === '/api/plugin-market/status') return json({ supported: true, instance_id: 'i1', name: 'T01', plugins: [{ name: 'widget', kind: 'notifier', builtIn: true, installed: true, version: '1.0.0', state: 'builtin' }] });
    if (pathname === '/api/plugin-market/installed') return json({ plugins: {} });
    if (pathname === '/api/attention/settings/guide') return json({ dismissed: true, pageOnly: false, paired: false, tested: false, updatedAt: null });
    if (pathname === '/api/attention/tokens') return json({ tokens: [] });
    if (pathname === '/api/attention/settings/summary') return json({ enabled: false, provider: 'deepseek', model: '', providers: [] });
    if (pathname === '/api/attention/market') return json({ plugins: [] });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().sources.length > 0);
  const press = locator => (wide ? locator.click() : locator.tap());
  const settled = () => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
  await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await settled();
  // The switch and the status ("This device") and the language of the window (Settings) are in the Desktop window's page of the Plugin market.
  const openGroup = () => openPluginPage(page, 'widget');
  const openShared = openGroup;
  // Leaves the page and the group: back to the list on a phone, another group on a computer (its data is read again when it is shown again).
  const closeGroup = async () => { await closePluginPage(page); if (wide) await openSettingsGroup(page, 'account-security'); else await backToList(page); };
  const status = () => page.locator('#h5-attention-widget-status').innerText();
  const shot = async name => { if (SHOTS) { await page.locator('#h5-attention-widget').scrollIntoViewIfNeeded(); await settled(); await page.screenshot({ path: path.join(SHOTS, `attention-widget-${name}.png`) }); } };
  return { context, page, errors, openGroup, openShared, closeGroup, press, status, shot, settled };
}

async function assertFits(page, label) {
  const result = await page.evaluate(() => {
    const scope = document.querySelector('#h5-attention-widget');
    const nodes = [scope, ...scope.querySelectorAll('*')];
    const inner = document.documentElement.clientWidth;
    return { outside: nodes.filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > inner + 0.5 || r.left < -0.5); }).map(el => el.id || String(el.className).slice(0, 60) || el.tagName), scroll: document.documentElement.scrollWidth - innerWidth };
  });
  assert.deepEqual(result.outside, [], `${label}: nothing outside the screen`);
  assert.ok(result.scroll <= 0, `${label}: no sideways scroll`);
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // Phone: running, then off, language, a refused save, on again with a build.
    {
      const model = { setting: { ...BASE_SETTING }, calls: [], reads: 0 };
      const { context, page, errors, openGroup, openShared, closeGroup, press, status, shot } = await openPage(browser, { model });
      assert.deepEqual(model.calls, [], 'nothing is read until the group opens');
      await openGroup();
      await page.waitForFunction(() => { const input = document.getElementById('h5-attention-widget-enabled'); return input && !input.disabled && input.checked; });
      assert.equal(await page.getAttribute('#h5-attention-widget-enabled', 'aria-label'), 'Desktop window (macOS)');
      assert.equal(await status(), 'Status: Running');
      await openShared();
      await page.waitForFunction(() => document.getElementById('h5-attention-widget-language'));
      assert.equal(await page.inputValue('#h5-attention-widget-language'), 'auto');
      await openGroup();
      await page.waitForFunction(() => { const input = document.getElementById('h5-attention-widget-enabled'); return input && !input.disabled; });
      assert.match(await page.locator('#h5-attention-widget').innerText(), /stays above other windows/);
      // The language is in the page's Settings, the switch under "This device" (named after this engine).
      const order = await page.evaluate(() => ['h5-sec-widget-language', 'h5-plugin-device-title', 'h5-sec-widget-enabled'].map(id => document.getElementById(id)).map((node, index, all) => index && Boolean(all[index - 1].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)));
      assert.deepEqual(order, [0, true, true], 'the language, then This device, then the switch');
      assert.match(await page.locator('#h5-plugin-device-title').textContent(), /^This device · \S/);
      // The window preferences: echoed, saved at once one by one.
      for (const id of ['hotkeys', 'dim-when-idle', 'show-activity', 'line-pass-through', 'clip-bubble']) assert.equal(await page.isChecked(`#h5-attention-widget-${id}`), true, id);
      assert.equal(await page.getAttribute('#h5-attention-widget-hotkeys', 'aria-label'), 'Global shortcuts (Ctrl+Option+T panel, Ctrl+Option+N new task)');
      assert.equal(await page.getAttribute('#h5-attention-widget-dim-when-idle', 'aria-label'), 'Fade when idle');
      assert.equal(await page.getAttribute('#h5-attention-widget-show-activity', 'aria-label'), 'Show working agents');
      assert.match(await page.locator('#h5-attention-widget-login').innerText(), /pm2 startup and pm2 save/);
      for (const [id, field] of [['hotkeys', 'hotkeys'], ['dim-when-idle', 'dim_when_idle'], ['show-activity', 'show_activity'], ['line-pass-through', 'line_pass_through'], ['clip-bubble', 'clip_bubble']]) {
        const before = model.calls.length;
        await press(page.locator(`#h5-attention-widget-${id}`));
        await page.waitForFunction(count => document.getElementById('h5-attention-widget-feedback').innerText === 'Saved', before);
        await page.waitForFunction(selector => !document.querySelector(selector).checked, `#h5-attention-widget-${id}`);
        assert.equal(model.calls.at(-1), `PUT {"${field}":false}`);
        assert.equal(model.setting[field], false);
      }
      await press(page.locator('#h5-attention-widget-hotkeys'));
      await page.waitForFunction(() => document.getElementById('h5-attention-widget-hotkeys').checked);
      assert.equal(model.calls.at(-1), 'PUT {"hotkeys":true}');
      await page.waitForFunction(() => !document.getElementById('h5-attention-widget-hotkeys').disabled);
      await assertFits(page, 'phone');
      await shot('phone-running');

      await press(page.locator('#h5-attention-widget-enabled'));
      await page.waitForFunction(() => /Off$/.test(document.getElementById('h5-attention-widget-status').innerText));
      assert.equal(await page.isChecked('#h5-attention-widget-enabled'), false);
      assert.equal(model.calls.at(-1), 'PUT {"enabled":false}');
      assert.equal(await page.locator('#h5-attention-widget-feedback').innerText(), 'Saved');

      await openShared();
      await page.waitForFunction(() => { const select = document.getElementById('h5-attention-widget-language'); return select && !select.disabled; });
      await page.selectOption('#h5-attention-widget-language', 'zh');
      await page.waitForFunction(() => window.H5UI && document.getElementById('h5-attention-widget-language').value === 'zh');
      await page.waitForFunction(count => document.getElementById('h5-attention-widget-feedback-shared').innerText === 'Saved', model.calls.length);
      assert.equal(model.calls.at(-1), 'PUT {"language":"zh"}');

      model.failPut = true;
      await page.selectOption('#h5-attention-widget-language', 'en');
      await page.waitForFunction(() => /Failed/.test(document.getElementById('h5-attention-widget-feedback-shared').innerText));
      await page.waitForFunction(() => document.getElementById('h5-attention-widget-language').value === 'zh');
      assert.equal(await page.locator('#h5-attention-widget-feedback-shared').innerText(), 'Failed: language must be one of: auto, en, zh');
      model.failPut = false;
      await openGroup();
      await page.waitForFunction(() => { const input = document.getElementById('h5-attention-widget-enabled'); return input && !input.disabled; });

      // On again: a build runs, the status says so and is read again until the window runs.
      model.reads = 0;
      await press(page.locator('#h5-attention-widget-enabled'));
      await page.waitForFunction(() => /Building the window…$/.test(document.getElementById('h5-attention-widget-status').innerText));
      await shot('phone-building');
      await page.waitForFunction(() => /Running$/.test(document.getElementById('h5-attention-widget-status').innerText), null, { timeout: 15000 });
      assert.equal(model.calls.filter(call => call === 'PUT {"enabled":true}').length, 1);

      // A window that cannot watch the pointer: the card says why clicks do not pass through.
      model.setting = { ...BASE_SETTING, line_pass_blocked: true };
      await closeGroup();
      await openGroup();
      await page.waitForFunction(() => Boolean(document.getElementById('h5-attention-widget-line-blocked')));
      assert.equal(await page.locator('#h5-attention-widget-line-blocked').innerText(), 'Clicks cannot pass through on this Mac: the pointer cannot be watched');
      await assertFits(page, 'phone, blocked');

      // The bubble of the shared clipboard: without the Accessibility permission the row says so, with a button; allowed, and without the app.
      const clipHint = () => page.locator('#h5-attention-widget-clip-bubble-desc').innerText();
      model.setting = { ...BASE_SETTING, clip_paste: false };
      await closeGroup();
      await openGroup();
      await page.waitForFunction(() => Boolean(document.getElementById('h5-attention-widget-accessibility')));
      assert.equal(await clipHint(), 'Types into the focused field: needs the Accessibility permission');
      await assertFits(page, 'phone, no permission');
      await shot('phone-clip-permission');
      await press(page.locator('#h5-attention-widget-accessibility'));
      await page.waitForTimeout(200);
      assert.equal(model.accessibility, 1);
      for (const [patch, text] of [[{ clip_paste: true }, 'Types into the focused field: allowed'], [{ clip_active: false, clip_paste: false }, 'Needs the Shared clipboard app, with this computer sharing its clipboard'], [{ running: false }, 'Needs the desktop window to be running']]) {
        model.setting = { ...BASE_SETTING, ...patch };
        await closeGroup();
        await openGroup();
        await page.waitForFunction(expected => { const node = document.getElementById('h5-attention-widget-clip-bubble-desc'); return node && node.innerText === expected; }, text);
        assert.equal(await page.locator('#h5-attention-widget-accessibility').count(), 0);
      }

      // A window that stopped: its error is shown.
      model.setting = { ...BASE_SETTING, running: false, last_error: 'The window stopped (exit code 3)' };
      await closeGroup();
      await openGroup(); // read again when opened
      await page.waitForFunction(() => /exit code 3/.test(document.getElementById('h5-attention-widget-status').innerText));
      assert.equal(await status(), 'Status: The window stopped (exit code 3)');
      await assertFits(page, 'phone, error');
      assert.deepEqual(errors, []);
      await context.close();
    }

    // Computer: no command line tools; another system; an older server.
    {
      const model = { setting: { ...BASE_SETTING, swiftc: false, running: false, last_error: 'Xcode command line tools needed: xcode-select --install' }, calls: [], reads: 0 };
      const { context, page, errors, openGroup, status } = await openPage(browser, { wide: true, model });
      await openGroup();
      await page.waitForFunction(() => /xcode-select --install/.test((document.getElementById('h5-attention-widget-status') || {}).innerText || ''));
      assert.equal(await status(), 'Status: Xcode command line tools needed: xcode-select --install');
      assert.equal(await page.isDisabled('#h5-attention-widget-enabled'), false, 'the switch still works (the tools may be installed later)');
      assert.deepEqual(errors, []);
      await context.close();
    }
    {
      const model = { setting: { ...BASE_SETTING, platform_supported: false, swiftc: false, running: false }, calls: [], reads: 0 };
      const { context, page, errors, openGroup, openShared, status } = await openPage(browser, { wide: true, model });
      await openGroup();
      await page.waitForFunction(() => Boolean(document.getElementById('h5-attention-widget-status')));
      assert.equal(await status(), 'Status: Not supported on this system');
      assert.equal(await page.isDisabled('#h5-attention-widget-enabled'), true);
      await openShared();
      await page.waitForFunction(() => document.getElementById('h5-attention-widget-language'));
      assert.equal(await page.isDisabled('#h5-attention-widget-language'), true);
      for (const id of ['hotkeys', 'dim-when-idle', 'show-activity', 'line-pass-through', 'clip-bubble']) assert.equal(await page.isDisabled(`#h5-attention-widget-${id}`), true, id);
      assert.deepEqual(errors, []);
      await context.close();
    }
    {
      // A server from before the preferences: only the switch.
      const setting = { ...BASE_SETTING };
      delete setting.hotkeys; delete setting.dim_when_idle; delete setting.show_activity; delete setting.line_pass_through; delete setting.clip_bubble;
      const model = { setting, calls: [], reads: 0 };
      const { context, page, errors, openGroup } = await openPage(browser, { wide: true, model });
      await openGroup();
      await page.waitForFunction(() => Boolean(document.getElementById('h5-attention-widget-status')));
      assert.equal(await page.locator('#h5-attention-widget-enabled').count(), 1);
      for (const id of ['hotkeys', 'dim-when-idle', 'show-activity', 'line-pass-through', 'clip-bubble']) assert.equal(await page.locator(`#h5-attention-widget-${id}`).count(), 0, id);
      assert.deepEqual(errors, []);
      await context.close();
    }
    {
      const model = { setting: null, calls: [], reads: 0 };
      const { context, page, errors, openGroup } = await openPage(browser, { wide: true, model });
      await openGroup();
      await page.waitForFunction(() => window.H5UI && document.querySelector('.h5-plugin-page[data-page="widget"]'));
      await page.waitForFunction(() => { const node = document.getElementById('h5-attention-widget'); return node && node.hidden; });
      assert.deepEqual(model.calls, ['GET', 'GET'], 'read once by the language and once by the switch');
      assert.equal(await page.locator('#h5-sec-widget-enabled').isVisible(), false, 'a card with nothing in it is not shown');
      assert.deepEqual(errors, []);
      await context.close();
    }

    // Chinese phone.
    {
      const model = { setting: { ...BASE_SETTING, enabled: false, running: false }, calls: [], reads: 0 };
      const { context, page, errors, openGroup, openShared, status, shot } = await openPage(browser, { chinese: true, model });
      await openShared();
      await page.waitForFunction(() => document.getElementById('h5-attention-widget-language'));
      const options = await page.locator('#h5-attention-widget-language option').allInnerTexts();
      assert.ok(options.every(option => !/[A-Za-z]{3}/.test(option)), options.join(','));
      assert.ok(!/Window language/.test(await page.locator('#h5-attention-widget-shared').innerText()));
      await openGroup();
      await page.waitForFunction(() => Boolean(document.getElementById('h5-attention-widget-status')));
      const text = await page.locator('#h5-attention-widget').innerText();
      assert.ok(!/Desktop window|stays above|Window language|Same as this page|Global shortcuts|Fade when idle|working agents|opens with T-Agent/.test(text), text);
      assert.match(text, /\u684c\u9762\u7a97\u53e3/);
      assert.equal(await page.locator('.h5-plugin-page[data-page="widget"] .h5-plugin-page-title').innerText(), '\u684c\u9762\u6d6e\u7a97\uff08macOS\uff09');
      assert.match(await status(), /\u5173\u95ed/);
      await assertFits(page, 'phone, Chinese');
      await shot('phone-zh');
      assert.deepEqual(errors, []);
      await context.close();
    }
    console.log('h5 attention widget settings browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
