// Browser test of the pages opened from Settings (scripts/h5-shell/PanelPage.jsx, use-settings-pages.mjs; "A page opened from Settings" in docs/design/page-navigation.md) in real Chromium,
// with the server mocked. At 1440 x 900 with a pointer: a page stands in Settings' pane (no second panel), a row's page is a peer of a group, other pages are pushed with a back line,
// the back line, Escape and the browser's Back go one step each, scroll and focus come back, unsaved edits are asked about for every way of leaving, a page asked for while Settings is
// closed opens Settings on it, and "On this page" lists its headings. At 390 x 844 in touch input mode: a page is a sub-page of the layer (the grip stays, no dialog), two deep and back,
// what a page runs stops as it starts to leave, and a one-line row has its description for assistive technology. H5_SHOT_DIR=<dir> saves pictures in English and Chinese.
const { chromium } = require('playwright');
const { addShell } = require('./h5-shell-test-script.cjs');
const { settled } = require('./browser-test-wait.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.H5_SHOT_DIR || '';
const html = fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, '');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function mockServer() {
  window.calls = [];
  // The intervals that run, by their delay: the QR login polls every 2 seconds.
  window.intervals = new Map();
  const set = window.setInterval.bind(window);
  const clear = window.clearInterval.bind(window);
  window.setInterval = (run, ms, ...rest) => { const id = set(run, ms, ...rest); window.intervals.set(id, ms); return id; };
  window.clearInterval = id => { window.intervals.delete(id); clear(id); };
  const apps = ['maps', 'protos', 'learn', 'mail', 'browser', 'usage-time'].map(id => ({ id, title: { maps: 'Mind maps', protos: 'Prototypes', learn: 'Learn', mail: 'Mail', browser: 'Browser extension', 'usage-time': 'Usage time' }[id], summary: '', icon: id, kind: 'app', platforms: ['web'], default: true, on: id !== 'protos', can_disable: true, pinnable: true, pinned: id === 'learn' }));
  const market = Array.from({ length: 30 }, (_, i) => ({ name: `plugin-${String(i).padStart(2, '0')}`, kind: 'listener', description: `Plugin number ${i} of the test list.`, version: '1.0.0', installed: true, installedVersion: '1.0.0', origin: 'index' }));
  const notifier = (name, extra) => ({ name, version: '1.0.0', description: name, loaded: true, error: null, enabled: true, configured: false, summary: 'Not set up', statuses: {}, settings: true, test: true, customUi: null, ...extra });
  const tg = { loggedIn: false, step: 'none', apiId: null, hasApiHash: false, phone: '', account: null, target: null, callSeconds: 30 };
  const rules = { statuses: ['waiting_user'], modes: {}, messageDelayMinutes: 3, callDelayMinutes: 0, quietHours: { enabled: false, start: '22:00', end: '08:00', timeZone: '' }, rateLimit: { message: 20, call: 6 }, publicUrl: '', agentMessages: true };
  const routes = {
    '/auth/me': { work_dir: null, effective_work_dir: '/home/t/tasks', access_mode: 'remote', authenticator_bound: true, listen_host: '0.0.0.0' },
    '/api/apps': { platform: 'web', apps, pins: { order: ['learn'], bar: 'learn', rail: ['learn'], max_bar: 1, max_rail: 3 } },
    '/api/usage-time/summary': { enabled: true, tiles: [], days: [], tasks: [], surfaces: { learn: 5400, 'usage-time': 600 }, data: { count: 5, first_at: Date.now() - 45 * 86400000, retention_days: 730 } },
    '/api/remote-servers': [], '/api/service-links': { supported: true, links: [] },
    '/api/system/version': { app_version: '2.109.0', boot_id: 'b1', restart: { supported: true } },
    '/api/plugin-market/status': { supported: true, instance_id: 'i-home', name: 'Home Mac', plugins: [
      ...['claude', 'email', 'telegram'].map(name => ({ name, kind: name === 'claude' ? 'listener' : 'notifier', builtIn: true, installed: true, version: '1.0.0', state: 'builtin' })),
      ...market.map(item => ({ name: item.name, kind: item.kind, builtIn: false, installed: true, version: '1.0.0', origin: 'index', state: 'installed' })),
    ] },
    '/api/plugin-market/installed': { plugins: {} },
    '/api/attention/market': { plugins: market, sources: [] },
    '/api/attention/plugins': { listeners: [], notifiers: [notifier('telegram', { customUi: 'telegram' }), notifier('email')] },
    '/api/attention/plugins/telegram/config': { name: 'telegram', enabled: true, schema: [], test: true, customUi: 'telegram', values: {} },
    '/api/attention/settings/summary': { enabled: false, provider: 'deepseek', model: '', providers: [{ id: 'deepseek', label: 'DeepSeek', hasApiKey: true }] },
    '/api/attention/tokens': { tokens: [] },
    '/api/browser-ext': { protocol: 1, connected: false, browsers: [], extension_dir: '/x', extension_present: true, server_url: 'http://127.0.0.1:3000' },
  };
  window.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    const key = String(url).split('?')[0];
    window.calls.push({ method, url: key });
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    if (key === '/api/attention-notify/config') return reply({ rules, statuses: ['todo', 'waiting_user', 'done'], modes: ['message', 'call', 'off'], notifiers: [{ name: 'telegram', label: 'Telegram', configFields: [], status: tg }], recent: [] });
    if (key === '/api/attention-notify/telegram/qr/start') { Object.assign(tg, { step: 'qr' }); return reply({ ...tg, url: 'tg://login?token=A', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>' }); }
    if (key === '/api/attention-notify/telegram/qr/status') return reply({ ...tg, url: 'tg://login?token=A', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>' });
    if (routes[key] && method === 'GET') return reply(routes[key]);
    return reply({ error: 'NOT_FOUND' }, 404);
  };
}

async function openPage(browser, { width, height, zh = false, touch = false }) {
  const context = await browser.newContext({ viewport: { width, height }, ...(touch ? { hasTouch: true, isMobile: true } : {}), ...(SHOTS ? { deviceScaleFactor: 2 } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://app.test/', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('http://app.test/');
  if (zh) await page.evaluate(() => localStorage.setItem('ta-lang', 'zh'));
  await page.addStyleTag({ content: read('public/css/h5.css') });
  await page.evaluate(mockServer);
  for (const file of ['public/js/local-keys.js', 'public/js/i18n.js', 'public/js/i18n-zh-ui.js', 'public/js/i18n-zh-server.js', 'public/js/i18n-zh-extra.js']) await page.addScriptTag({ content: read(file) });
  await addShell(page);
  // The actions h5.js registers (it is not loaded here); closing asks about unsaved edits first, as there.
  await page.evaluate(wide => {
    let seq = 0;
    window.H5UI.set({ wide });
    window.H5UI.actions.openSettings = group => window.H5UI.set({ settingsOpen: true, settingsTarget: typeof group === 'string' && group ? { id: group, seq: ++seq } : null });
    window.H5UI.actions.closeSettings = options => {
      const close = () => window.H5UI.set({ settingsOpen: false, settingsTarget: null });
      const leave = options && options.confirmed ? true : window.H5UI.settingsLeave();
      if (leave === true) close(); else void leave.then(ok => { if (ok) close(); });
    };
  }, width >= 900);
  return { context, page, errors };
}

const openSettings = async (page, id) => {
  await page.evaluate(next => window.H5UI.actions.openSettings(next), id || null);
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await settled(page);
};
const pageNode = (page, id) => page.locator(`.h5-plugin-page[data-page="${id}"]`);
const pageCount = page => page.locator('.h5-plugin-page').count();
const shown = async (page, id) => { await pageNode(page, id).locator('.h5-plugin-page-title').waitFor({ state: 'visible' }); await settled(page); };
const gone = async (page, id) => { await pageNode(page, id).waitFor({ state: 'detached' }); await settled(page); };
const settingsGone = async page => { await page.waitForFunction(() => !document.getElementById('h5-settings')); };
const focusedTitleOf = page => page.evaluate(() => { const node = document.activeElement; const box = node && node.closest('.h5-plugin-page'); return box && node.classList.contains('h5-plugin-page-title') ? box.dataset.page : null; });
const sideways = page => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
const catalogRow = (page, id) => page.locator(`#h5-plugins-installed .h5-catalog-row[data-id="${id}"] .h5-catalog-open`);
const openCatalogue = async page => {
  await page.locator('#h5-settings-group-plugins').click();
  await catalogRow(page, 'plugin-29').waitFor();
  await settled(page);
};
const paneTop = page => page.locator('.h5-settings-body').evaluate(node => Math.round(node.scrollTop));

async function computer(browser) {
  const { context, page, errors } = await openPage(browser, { width: 1440, height: 900 });
  // A row's page is a peer of a group: in the pane, its row marked, the list there, no back line, Escape closes Settings.
  await openSettings(page);
  await page.locator('#h5-settings-page-t-attention').click();
  await shown(page, 'feature:attention');
  assert.equal(await page.locator('.h5-layer').count(), 1, 'no second panel');
  assert.equal(await page.locator('.h5-settings-body .h5-plugin-page[data-page="feature:attention"][data-surface="settings:page"]').count(), 1, 'the page is in the pane');
  assert.ok(await page.locator('.h5-settings-list').isVisible(), 'the list stays');
  assert.equal(await page.locator('#h5-settings-page-t-attention').getAttribute('aria-current'), 'page');
  assert.equal(await page.locator('.h5-settings-row.Mui-selected').count(), 1, 'one row is marked');
  assert.equal(await page.locator('.h5-plugin-page-back').count(), 0);
  assert.equal(await page.locator('.h5-setting-group:visible').count(), 0, 'the groups are out of the way');
  assert.equal(await focusedTitleOf(page), 'feature:attention', 'the focus is on the page’s title');
  await shot(page, 'desktop-attention-en');
  assert.equal(await sideways(page) <= 0, true);
  await page.keyboard.press('Escape');
  await settingsGone(page);

  // A page of the catalogue: pushed over it, with a back line; the row stays marked; back to the same place and control.
  await openSettings(page);
  await openCatalogue(page);
  await catalogRow(page, 'plugin-24').scrollIntoViewIfNeeded();
  const at = await paneTop(page);
  assert.ok(at > 100, `the catalogue is scrolled (${at})`);
  await catalogRow(page, 'plugin-24').click();
  await shown(page, 'plugin-24');
  const back = page.locator('.h5-plugin-page-back');
  assert.equal(await back.textContent(), 'Apps and plugins');
  assert.equal(await back.getAttribute('aria-label'), 'Back: Apps and plugins');
  assert.equal(await page.locator('#h5-settings-group-plugins').getAttribute('aria-selected'), 'true', 'its row stays marked');
  assert.equal(await paneTop(page), 0, 'the page starts at its top');
  assert.equal(await focusedTitleOf(page), 'plugin-24');
  const [backBox, titleBox] = [await back.locator('svg').boundingBox(), await pageNode(page, 'plugin-24').locator('.h5-plugin-page-title').boundingBox()];
  assert.ok(Math.abs(backBox.x - titleBox.x) <= 6, `the back line starts where the title does (${backBox.x} / ${titleBox.x})`);
  await shot(page, 'desktop-plugin-en');
  await page.keyboard.press('Escape');
  await gone(page, 'plugin-24');
  assert.ok(Math.abs(await paneTop(page) - at) <= 2, `back at its scroll position (${await paneTop(page)} / ${at})`);
  assert.equal(await page.evaluate(() => document.activeElement.closest('.h5-catalog-row').dataset.id), 'plugin-24', 'the focus is back on the row that opened it');
  await page.keyboard.press('Escape');
  await settingsGone(page);

  // T-Attention, a notifier over it, the browser's Back: one step each.
  await openSettings(page);
  await page.locator('#h5-settings-page-t-attention').click();
  await shown(page, 'feature:attention');
  const row = page.locator('#h5-plugins-notifiers .h5-plugin-notifier[data-name="telegram"]');
  await row.click();
  await shown(page, 'telegram');
  assert.equal(await page.locator('.h5-plugin-page-back').getAttribute('aria-label'), 'Back: T-Attention');
  assert.equal(await page.locator('#h5-settings-page-t-attention').getAttribute('aria-current'), 'page', 'the root’s row stays marked');
  await page.goBack();
  await gone(page, 'telegram');
  await shown(page, 'feature:attention');
  assert.equal(await page.evaluate(() => Boolean(document.activeElement.closest('.h5-plugin-notifier[data-name="telegram"]'))), true, 'the focus is back on the notifier’s row');
  await row.click();
  await shown(page, 'telegram');
  await page.locator('.h5-plugin-page-back').click();
  await gone(page, 'telegram');
  // Another row shows that row's content; a row's page is the whole stack however it is reached.
  await row.click();
  await shown(page, 'telegram');
  await page.locator('#h5-settings-group-keys-storage').click();
  await gone(page, 'telegram');
  assert.equal(await pageCount(page), 0);
  assert.equal(await page.locator('#h5-set-keys-storage').isVisible(), true);
  await page.evaluate(() => window.H5UI.actions.closeSettings({ confirmed: true }));
  await settingsGone(page);

  // Unsaved edits are asked about before the page that holds them goes, for every way of leaving.
  await openSettings(page);
  await page.locator('#h5-settings-page-t-attention').click();
  await row.click();
  await shown(page, 'telegram');
  await page.evaluate(() => { window.forgetCard = window.H5UI.registerSettingsCard({ title: 'Mailbox', group: 'x', page: 'telegram', unsaved: () => Boolean(document.querySelector('.h5-plugin-page[data-page="telegram"]')) }); }); // like a card: it is there while its page is
  const ways = {
    'the back line': () => page.locator('.h5-plugin-page-back').click(),
    Escape: () => page.keyboard.press('Escape'),
    'the browser’s Back': () => page.goBack(),
    'another row': () => page.locator('#h5-settings-group-keys-storage').click(),
    'closing Settings': () => page.locator('#h5-close-settings').click(),
  };
  for (const [name, leave] of Object.entries(ways)) {
    await leave();
    await page.locator('#h5-confirm-title').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#h5-confirm-title').textContent(), 'Discard changes?', name);
    await page.locator('#h5-confirm-cancel').click();
    await page.locator('#h5-confirm-title').waitFor({ state: 'detached' });
    await settled(page);
    assert.equal(await pageNode(page, 'telegram').isVisible(), true, `${name}: Keep editing keeps the page`);
    assert.equal(await page.evaluate(() => window.H5UI.get().settingsOpen), true, `${name}: and Settings`);
  }
  // A page under it holds no edits: nothing is asked for it; "Discard" goes.
  await page.locator('.h5-plugin-page-back').click();
  await page.locator('#h5-confirm-accept').click();
  await gone(page, 'telegram');
  await page.locator('#h5-confirm').waitFor({ state: 'detached' });
  await page.evaluate(() => window.forgetCard());
  await page.keyboard.press('Escape');
  await settingsGone(page);

  // A page asked for while Settings is closed: Settings opens on it, over what rule 4 names; closing returns to where the person was.
  await page.evaluate(() => { const button = document.createElement('button'); button.id = 'h5-outside'; button.textContent = 'outside'; document.body.append(button); button.focus(); });
  await openSettings(page, 'telegram');
  await shown(page, 'telegram');
  assert.equal(await page.locator('.h5-plugin-page-back').getAttribute('aria-label'), 'Back: T-Attention');
  await page.locator('.h5-plugin-page-back').click();
  await gone(page, 'telegram');
  await shown(page, 'feature:attention');
  await page.keyboard.press('Escape');
  await settingsGone(page);
  await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-outside');
  await openSettings(page, 'plugin:plugin-03');
  await shown(page, 'plugin-03');
  assert.equal(await page.locator('.h5-plugin-page-back').getAttribute('aria-label'), 'Back: Apps and plugins');
  await page.locator('.h5-plugin-page-back').click();
  await gone(page, 'plugin-03');
  assert.equal(await page.locator('#h5-set-plugins').isVisible(), true);
  // A link from a page into a group.
  await openSettings(page, 'app:usage-time');
  await shown(page, 'app:usage-time');
  await page.locator('#h5-usage-recording-open').click();
  await gone(page, 'app:usage-time');
  assert.equal(await page.locator('#h5-set-usage-recording').isVisible(), true);

  // "On this page" lists the headings of a page.
  await openSettings(page, 'app:browser');
  await shown(page, 'app:browser');
  await page.locator('#h5-settings-index .h5-settings-index-entry').first().waitFor();
  const headings = await page.locator('#h5-settings-index .h5-settings-index-entry').evaluateAll(nodes => nodes.map(node => node.dataset.heading));
  assert.ok(headings.length >= 3, `three headings or more (${headings})`);
  assert.equal(await pageNode(page, 'app:browser').evaluate((node, ids) => ids.every(id => node.querySelector(`#${id}`)), headings), true, 'the headings are the page’s');
  assert.equal(await sideways(page) <= 0, true);
  await shot(page, 'desktop-app-en');
  // A search result that lives in a page leads into it.
  await page.evaluate(() => window.H5UI.actions.closeSettings({ confirmed: true }));
  await settingsGone(page);
  await openSettings(page);
  await page.locator('#h5-settings-search').fill('summary');
  await page.locator('#h5-settings-result-attention-summary').click();
  await shown(page, 'feature:attention');
  assert.equal(await page.locator('#h5-settings-page-t-attention').getAttribute('aria-current'), 'page');
  assert.equal(await pageNode(page, 'feature:attention').locator('#h5-sec-attention-summary').isVisible(), true);
  await page.keyboard.press('Escape'); // the field may still hold the search: Settings goes with one or two
  await page.evaluate(() => window.H5UI.actions.closeSettings({ confirmed: true }));
  await settingsGone(page);
  // The settings button of an app's own screen opens its page in Settings; closing returns to the session page.
  await page.evaluate(() => { // the app's two actions of h5.js
    window.H5UI.actions.openUsageTime = () => window.H5UI.openApp('usage-time');
    window.H5UI.actions.closeUsageTime = () => window.H5UI.closeApp('usage-time');
    window.H5UI.actions.openUsageTime();
  });
  // Usage time has a row of its own in the home (at most five apps have one: the pinned, then the most used; the mock gives it recorded use), so
  // Escape on its page closes Settings.
  await page.locator('#h5-usage-time-settings').click();
  await shown(page, 'app:usage-time');
  assert.equal(await page.locator('#h5-settings-app-usage-time').getAttribute('aria-current'), 'page', 'its row is marked');
  assert.equal(await page.locator('.h5-layer').count(), 1, 'the app’s screen went, Settings is the one panel');
  await page.keyboard.press('Escape');
  await settingsGone(page);
  await page.waitForFunction(() => !document.querySelector('.h5-layer'));
  assert.deepEqual(errors, []);
  await context.close();
}

async function phone(browser) {
  const { context, page, errors } = await openPage(browser, { width: 390, height: 844, touch: true });
  await openSettings(page);
  // A one-line row has its description for assistive technology.
  const about = id => page.locator(id).evaluate(node => document.getElementById(node.getAttribute('aria-describedby')).textContent);
  assert.equal(await about('#h5-settings-group-engines'), 'Devices, linking, main engine, file access');
  assert.equal(await about('#h5-settings-app-mail'), 'On');
  await page.locator('#h5-settings-page-t-attention').tap();
  await shown(page, 'feature:attention');
  const layer = await page.locator('#h5-settings .h5-layer').boundingBox();
  assert.ok(layer.height < 844 && await page.locator('#h5-settings .h5-design-handle').isVisible(), 'the page is in the layer, the grip stays');
  assert.equal(await page.locator('.MuiDialog-root').count(), 0, 'no dialog');
  assert.equal(await page.locator('#h5-settings .h5-layer-sub .h5-plugin-page[data-surface="settings:page"]').count(), 1);
  assert.equal(await focusedTitleOf(page), 'feature:attention');
  await shot(page, 'phone-attention-en');
  // Two pages deep, the polling of the QR login, and the way back.
  const row = page.locator('#h5-plugins-notifiers .h5-plugin-notifier[data-name="telegram"]');
  await row.tap();
  await shown(page, 'telegram');
  await page.locator('#h5-tg-apiid').fill('12345');
  await page.locator('#h5-tg-apihash').fill('0123456789abcdef0123456789abcdef');
  await page.locator('#h5-tg-qr-start').tap();
  const polls = () => page.evaluate(() => window.calls.filter(call => call.url === '/api/attention-notify/telegram/qr/status').length);
  await page.waitForFunction(() => window.calls.some(call => call.url === '/api/attention-notify/telegram/qr/status'));
  // As the page starts to leave, while it is still drawn, what it runs has stopped: looked at in the same frame as the press.
  const polling = () => page.evaluate(() => [...window.intervals.values()].filter(ms => ms === 2000).length);
  assert.equal(await polling(), 1, 'the QR login is polled');
  const leaving = await pageNode(page, 'telegram').locator('.h5-plugin-page-back').evaluate(button => new Promise(done => {
    button.click();
    requestAnimationFrame(() => done({ drawn: document.querySelectorAll('.h5-plugin-page[data-page="telegram"] #h5-tg-state').length, intervals: [...window.intervals.values()].filter(ms => ms === 2000).length }));
  }));
  assert.deepEqual(leaving, { drawn: 1, intervals: 0 }, 'still drawn on its way out, and it polls no more');
  const before = await polls();
  await gone(page, 'telegram');
  assert.equal(await polls(), before, 'no request after it');
  assert.equal(await page.evaluate(() => Boolean(document.activeElement.closest('.h5-plugin-notifier[data-name="telegram"]'))), true, 'the focus is back on the row');
  await row.tap();
  await shown(page, 'telegram');
  await page.goBack();
  await gone(page, 'telegram');
  assert.equal(await pageCount(page), 1, 'one step: T-Attention stays');
  await page.goBack();
  await gone(page, 'feature:attention');
  assert.equal(await page.evaluate(() => window.H5UI.get().settingsOpen), true, 'and then the list');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'h5-settings-page-t-attention', 'the focus is back on its row');
  // Escape goes the same step, and a notifier's page asked for by its address returns to T-Attention's, then the list.
  await page.locator('#h5-settings-page-t-attention').tap();
  await shown(page, 'feature:attention');
  await page.keyboard.press('Escape');
  await gone(page, 'feature:attention');
  await openSettings(page, 'telegram');
  await shown(page, 'telegram');
  assert.equal(await pageCount(page), 2);
  assert.equal(await sideways(page) <= 0, true, 'no sideways scroll');
  // Half way in: a picture only.
  if (SHOTS) {
    await page.evaluate(() => window.H5UI.actions.closeSettings({ confirmed: true }));
    await settingsGone(page);
    await openSettings(page);
    const devtools = await context.newCDPSession(page);
    await devtools.send('Animation.enable');
    await devtools.send('Animation.setPlaybackRate', { playbackRate: 0.02 }); // the slide of 225ms then takes about 11s
    await page.locator('#h5-settings-page-t-attention').tap();
    await page.waitForTimeout(2500);
    await shot(page, 'phone-attention-halfway-en');
  }
  assert.deepEqual(errors, []);
  await context.close();
}

async function chinese(browser) {
  for (const [width, height, name] of [[1440, 900, 'desktop'], [390, 844, 'phone']]) {
    const { context, page, errors } = await openPage(browser, { width, height, zh: true, touch: width < 900 });
    for (const [id, pageId] of [['attention', 'feature:attention'], ['plugin:plugin-03', 'plugin-03'], ['app:browser', 'app:browser']]) {
      await openSettings(page, id);
      await shown(page, pageId);
      if (pageId === 'plugin-03' && width >= 900) assert.equal(await page.locator('.h5-plugin-page-back').textContent(), '\u5e94\u7528\u4e0e\u63d2\u4ef6');
      assert.equal(await sideways(page) <= 0, true);
      await shot(page, `${name}-${pageId.replace(/[^a-z0-9]+/g, '-')}-zh`);
      await page.evaluate(() => window.H5UI.actions.closeSettings({ confirmed: true }));
      await settingsGone(page);
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  try {
    await computer(browser);
    await phone(browser);
    if (SHOTS) await chinese(browser);
    console.log('h5 settings pages: ok');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
