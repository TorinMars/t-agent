// Browser test of T-Attention's page in Settings ("T-Attention's page" in docs/design/settings-rows.md; scripts/h5-shell/NotifyRules.jsx) in real Chromium with the
// server mocked: two notifiers set up (Telegram, the Android app) and one that is not (Email). At 1440 x 900 with a pointer and at 390 x 844 in touch input mode:
// the four parts, a notifier's page and the way back, each choice of "When to tell me" and the request it sends, a refusal, the missing column, "Staying calm",
// the AI summary's form, links and searches to the rules, the locked state of shared settings, 44px targets, English and Chinese.
// H5_SHOT_DIR=<dir> saves pictures.
const { chromium } = require('playwright');
const { addShell } = require('./h5-shell-test-script.cjs');
const { settled } = require('./browser-test-wait.cjs');
const { unmarked } = require('./browser-test-text.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.H5_SHOT_DIR || '';
const html = fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, '');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function mockServer(locked) {
  window.calls = [];
  const rules = { statuses: ['waiting_user', 'failed', 'review'], modes: { android: { waiting_user: 'call' }, telegram: { review: 'off' } }, messageDelayMinutes: 3, callDelayMinutes: 0, quietHours: { enabled: false, start: '22:00', end: '08:00', timeZone: '' }, rateLimit: { message: 20, call: 6 }, publicUrl: '', agentMessages: true, updates: 'quiet' };
  window.server = { rules, refuse: null };
  const view = () => ({
    rules: window.server.rules, statuses: ['todo', 'working', 'waiting_user', 'review', 'done', 'failed', 'cancelled'], modes: ['message', 'call', 'off'],
    notifiers: [{ name: 'telegram', label: 'Telegram', status: {} }, { name: 'email', label: 'Email', modes: ['message', 'off'], status: {} }, { name: 'android', label: 'Android app', modes: ['message', 'call', 'off'], status: {} }],
    recent: [{ at: '2026-11-12T10:00:00.000Z', notifier: 'telegram', item_id: 4, status: 'waiting_user', mode: 'message', outcome: 'sent' }],
  });
  const notifier = (name, extra) => ({ name, version: '1.0.0', description: name, loaded: true, error: null, enabled: true, configured: true, summary: '', statuses: {}, settings: false, test: true, customUi: null, ...extra });
  const tg = { loggedIn: true, step: 'done', apiId: 1, hasApiHash: true, phone: '+1***', account: { id: '1', name: 'Account One' }, target: null, callSeconds: 30 };
  const routes = {
    '/auth/me': { work_dir: null, effective_work_dir: '/home/t/tasks', access_mode: 'remote', authenticator_bound: true, listen_host: '0.0.0.0' },
    '/api/apps': { platform: 'web', apps: [], pins: { order: [], bar: null, rail: [], max_bar: 1, max_rail: 3 } },
    '/api/remote-servers': [], '/api/service-links': { supported: true, links: [] },
    '/api/system/version': { app_version: '2.109.0', boot_id: 'b1', restart: { supported: true } },
    '/api/plugin-market/status': { supported: true, instance_id: 'i-home', name: 'Home Mac', plugins: ['telegram', 'email', 'android'].map(name => ({ name, kind: 'notifier', builtIn: true, installed: true, version: '1.0.0', state: 'builtin' })) },
    '/api/plugin-market/installed': { plugins: {} }, '/api/attention/market': { plugins: [], sources: [] },
    '/api/attention/plugins': { listeners: [], notifiers: [notifier('telegram', { summary: 'Logged in as Account One \u2192 account 2 not chosen', customUi: 'telegram' }), notifier('android', { summary: '2 phones are connected', customUi: 'android' }), notifier('email', { configured: false, summary: 'Not set up', settings: true })] },
    '/api/attention/plugins/telegram/config': { name: 'telegram', enabled: true, schema: [], test: true, customUi: 'telegram', values: {} },
    '/api/attention/plugins/email/config': { name: 'email', enabled: true, schema: [], test: true, customUi: null, values: {} },
    '/api/attention/settings/summary': { enabled: false, provider: 'deepseek', model: '', providers: [{ id: 'deepseek', label: 'DeepSeek', hasApiKey: true }] },
    '/api/attention/settings/guide': { dismissed: true, pageOnly: false, paired: false, tested: false, updatedAt: null },
    '/api/attention/tokens': { tokens: [] },
  };
  window.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    const key = String(url).split('?')[0];
    const body = options.body ? JSON.parse(options.body) : null;
    window.calls.push({ method, url: key, body });
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    if (locked && key === '/api/main-engine') return reply({ main: { instance_id: 'm', name: 'K01', self: false, online: false, linked: true, supported: true }, candidates: [] });
    if (locked && key === '/api/settings-sync') return reply({ supported: true, scopes: {}, keys: [], peers: [{ name: 'K01', online: false, supported: true, last_sync_at: null, last_error: null }] });
    if (key === '/api/attention-notify/config' || key.endsWith('/main-settings/attention-notify/config')) {
      if (method === 'GET') return reply(view());
      if (window.server.refuse) return reply({ error: window.server.refuse }, 400);
      window.server.rules = { ...window.server.rules, ...body };
      return reply(view());
    }
    if (key === '/api/attention-notify/telegram/config') return reply(tg);
    if (key === '/api/attention/settings/summary' && method === 'PUT') { routes[key] = { ...routes[key], ...body }; return reply(routes[key]); }
    if (routes[key] && method === 'GET') return reply(routes[key]);
    return reply({ error: 'NOT_FOUND' }, 404);
  };
}

async function openPage(browser, { width, height, zh = false, touch = false, locked = false }) {
  const context = await browser.newContext({ viewport: { width, height }, ...(touch ? { hasTouch: true, isMobile: true } : {}), ...(SHOTS ? { deviceScaleFactor: 2 } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://app.test/', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('http://app.test/');
  if (zh) await page.evaluate(() => localStorage.setItem('ta-lang', 'zh'));
  await page.addStyleTag({ content: read('public/css/h5.css') });
  await page.evaluate(mockServer, locked);
  for (const file of ['public/js/local-keys.js', 'public/js/i18n.js', 'public/js/i18n-zh-ui.js', 'public/js/i18n-zh-server.js', 'public/js/i18n-zh-extra.js']) await page.addScriptTag({ content: read(file) });
  await addShell(page);
  await page.evaluate(wide => {
    let seq = 0;
    window.H5UI.set({ wide });
    window.H5UI.actions.openSettings = group => window.H5UI.set({ settingsOpen: true, settingsTarget: typeof group === 'string' && group ? { id: group, seq: ++seq } : null });
    window.H5UI.actions.closeSettings = () => window.H5UI.set({ settingsOpen: false, settingsTarget: null });
    window.H5UI.actions.attentionPrefs = () => ({ sound: true });
  }, width >= 900);
  return { context, page, errors };
}

const PAGE = '.h5-plugin-page[data-page="feature:attention"]';
const openAttention = async (page, id = 't-attention') => {
  await page.evaluate(next => window.H5UI.actions.openSettings(next), id);
  await page.locator(`${PAGE} #h5-sec-notify-rules .h5-row`).first().waitFor({ state: 'attached' });
  await page.locator(`${PAGE} .h5-plugin-notifier`).first().waitFor();
  await settled(page);
};
const puts = page => page.evaluate(() => window.calls.filter(call => call.method === 'PUT' && call.url === '/api/attention-notify/config').map(call => call.body));
const sent = async (page, count) => {
  await page.waitForFunction(n => window.calls.filter(call => call.method === 'PUT' && call.url === '/api/attention-notify/config').length === n, count);
  await page.waitForFunction(() => !document.querySelector('#h5-sec-notify-rules .Mui-disabled, #h5-sec-attention-calm .Mui-disabled'));
  return (await puts(page)).at(-1);
};
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
// The whole page: the pane (computer) or the layer's body (phone) is made as tall as its content for the picture.
const whole = async (page, name) => {
  if (!SHOTS) return;
  const size = page.viewportSize();
  const height = await page.evaluate(sel => { const box = document.querySelector('.h5-settings-body') && document.querySelector(sel).closest('.h5-settings-body') || document.querySelector(`${sel} .h5-plugin-page-body`); return box.scrollHeight - box.clientHeight; }, PAGE);
  await page.setViewportSize({ width: size.width, height: Math.round(size.height + Math.max(0, height) * (size.width < 600 ? 1.2 : 1)) });
  await settled(page);
  await shot(page, name);
  await page.setViewportSize(size);
  await settled(page);
};
const cell = async (page, notifier, status) => {
  const box = page.locator(`#h5-notify-mode-${notifier}-${status}`);
  if (!await box.isVisible()) await page.locator(`.h5-rule-event[data-status="${status}"] .h5-row-line`).click();
  await box.waitFor({ state: 'visible' });
  return box;
};
const choose = async (page, notifier, status, mode) => {
  await (await cell(page, notifier, status)).click();
  await page.locator(`[role="listbox"] li[data-value="${mode}"]`).click();
  await page.locator('[role="listbox"]').waitFor({ state: 'detached' });
};
const smallTargets = page => page.locator(PAGE).evaluate(node => [...node.querySelectorAll('button, [role="combobox"], input[type="number"], input[type="time"], input[type="checkbox"]')]
  .filter(el => el.getClientRects().length && !el.closest('[hidden], .MuiSwitch-root, .MuiCheckbox-root'))
  .map(el => { const box = (el.closest('.MuiInputBase-root') || el).getBoundingClientRect(); return { name: el.id || el.textContent.slice(0, 30), w: Math.round(box.width), h: Math.round(box.height) }; })
  .filter(box => box.h < 43.5 || box.w < 43.5));

async function run(browser, { phone, zh }) {
  const size = phone ? { width: 390, height: 844, touch: true } : { width: 1440, height: 900 };
  const tag = `${phone ? 'phone' : 'desktop'}-${zh ? 'zh' : 'en'}`;
  const { context, page, errors } = await openPage(browser, { ...size, zh });
  const words = zh ? await page.evaluate(() => ({ start: window.I18n.t('Start'), t: window.I18n.t('When to tell me'), calm: window.I18n.t('Staying calm'), more: window.I18n.t('More'), notifiers: window.I18n.t('Notifiers') })) : { start: 'Start', t: 'When to tell me', calm: 'Staying calm', more: 'More', notifiers: 'Notifiers' };
  await openAttention(page);
  // The four parts.
  assert.deepEqual(await page.locator(`${PAGE} .h5-setting-subheading`).allTextContents(), [words.start, words.notifiers, words.t, words.calm, words.more]);
  assert.equal(await page.locator(`${PAGE} .h5-plugin-notifier`).count(), 3);
  // The state line of each notifier (the server's English) is in the person's language, their names kept.
  const english = ['Logged in as Account One \u2192 account 2 not chosen', '2 phones are connected', 'Not set up'];
  const state = zh ? await page.evaluate(lines => lines.map(line => window.I18n.t(line)), english) : english;
  assert.deepEqual((await page.locator(`${PAGE} .h5-plugin-notifier .h5-plugin-summary`).allTextContents()).map(unmarked), state.map(unmarked));
  if (zh) assert.ok(state.every(line => /[\u4e00-\u9fff]/.test(line)), `Chinese lines: ${state}`);
  assert.equal(await page.locator(`${PAGE} .MuiButton-contained:visible`).count(), 0, 'no contained button on the page');
  if (zh) assert.equal(/Staying calm|When to tell me/.test(await page.locator(PAGE).textContent()), false);
  await whole(page, `${tag}-page`);
  // The column of a notifier that is not set up is missing, and the line under the table names it.
  assert.equal(await page.locator('#h5-notify-mode-email-failed').count(), 0);
  assert.deepEqual(await page.locator('.h5-notify-missing-link').evaluateAll(nodes => nodes.map(node => node.dataset.name)), ['email']);
  if (phone) {
    assert.equal(await page.locator('#h5-notify-table').count(), 0, 'a phone has rows, no table');
    assert.ok(await page.locator(`${PAGE} .h5-plugin-page-body`).evaluate(node => node.scrollWidth <= node.clientWidth), 'no sideways scroll');
    if (!zh) assert.equal(await page.locator('#h5-rule-waiting_user-sum').textContent(), 'Call: Android · Message: Telegram');
    assert.equal(await page.locator('#h5-notify-mode-telegram-waiting_user').isVisible(), false, 'the choices are closed');
  } else {
    assert.equal(await page.locator('#h5-notify-table thead th').count(), 3);
    assert.ok(await page.evaluate(() => { const table = document.getElementById('h5-notify-table'); return table.scrollWidth <= table.parentNode.clientWidth; }), 'the table fits');
  }
  // Each cell shows the stored value.
  if (!zh) {
    for (const [notifier, status, value] of [['telegram', 'waiting_user', 'Message'], ['android', 'waiting_user', 'Call'], ['telegram', 'review', 'Off'], ['android', 'review', 'Message'], ['telegram', 'done', 'Off']]) {
      assert.equal(await (await cell(page, notifier, status)).textContent(), value, `${notifier} ${status}`);
    }
    assert.equal(await (await cell(page, 'android', 'failed')).getAttribute('aria-label'), 'Failed: Android');
  }
  await (await cell(page, 'android', 'waiting_user')).click();
  await page.locator('[role="listbox"] li').first().waitFor();
  await settled(page);
  await shot(page, `${tag}-choice`);
  await page.keyboard.press('Escape');
  await page.locator('[role="listbox"]').waitFor({ state: 'detached' });
  // A choice sends the whole set of rules with that change and shows saved.
  await choose(page, 'telegram', 'failed', 'call');
  await page.waitForFunction(() => document.getElementById('h5-notify-saved-failed') && document.getElementById('h5-notify-saved-failed').textContent);
  const body = await sent(page, 1);
  assert.deepEqual(body.statuses, ['waiting_user', 'failed', 'review']);
  assert.deepEqual(body.modes.telegram, { waiting_user: 'message', failed: 'call', review: 'off', working: 'off', todo: 'off', done: 'off', cancelled: 'off' });
  assert.equal(body.modes.email.waiting_user, 'message', 'the notifier without a column keeps its modes');
  assert.deepEqual([body.messageDelayMinutes, body.callDelayMinutes, body.publicUrl, body.agentMessages, body.updates], ['3', '0', '', true, 'quiet']);
  assert.deepEqual(body.rateLimit, { message: '20', call: '6' });
  assert.equal(body.quietHours.enabled, false);
  // A refusal goes back, with the reason on the row.
  await page.evaluate(() => { window.server.refuse = 'telegram cannot make calls'; });
  await choose(page, 'telegram', 'waiting_user', 'call');
  await page.locator('#h5-notify-error-waiting_user').waitFor({ state: 'attached' });
  assert.match(await page.locator('#h5-notify-error-waiting_user').textContent(), zh ? /telegram/ : /telegram cannot make calls/);
  if (!zh) assert.equal(await page.locator('#h5-notify-mode-telegram-waiting_user').textContent(), 'Message');
  await page.evaluate(() => { window.server.refuse = null; });
  // Staying calm.
  await page.locator('#h5-notify-updates [data-value="bubble"]').click();
  assert.equal((await sent(page, 3)).updates, 'bubble');
  await page.locator('#h5-notify-message-delay').fill('5');
  await page.locator('#h5-notify-message-delay').press('Enter');
  assert.equal((await sent(page, 4)).messageDelayMinutes, '5');
  assert.equal(await page.locator('#h5-notify-quiet-start').count(), 0);
  await page.locator('#h5-notify-quiet').check();
  assert.equal((await sent(page, 5)).quietHours.enabled, true);
  await page.locator('#h5-notify-quiet-start').fill('23:00');
  await page.locator('#h5-notify-quiet-start').press('Enter');
  assert.equal((await sent(page, 6)).quietHours.start, '23:00');
  await page.locator('#h5-notify-limit-messages').fill('10');
  await page.locator('#h5-notify-limit-messages').blur();
  assert.deepEqual((await sent(page, 7)).rateLimit, { message: '10', call: '6' });
  // The AI summary: a row that opens its form.
  assert.equal(await page.locator('#h5-attention-summary-save').isVisible(), false);
  await page.locator('#h5-sec-attention-summary .h5-row-line').click();
  await page.locator('#h5-attention-summary-enabled').check();
  await page.locator('#h5-attention-summary-save').click();
  await page.locator('#h5-attention-summary-feedback', { hasText: zh ? /./ : 'Saved' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.find(call => call.method === 'PUT' && call.url === '/api/attention/settings/summary').body), { enabled: true, provider: 'deepseek', model: '' });
  // The setup guide's row.
  assert.equal(await page.locator('#h5-guide-show').count(), 1);
  if (phone) assert.deepEqual(await smallTargets(page), [], 'touch targets of 44px');
  if (phone) assert.ok(await page.evaluate(() => document.getElementById('h5-notify-updates').getBoundingClientRect().bottom <= document.getElementById('h5-notify-updates-hint').getBoundingClientRect().top + 0.5), 'the two choices lie over no text');
  // A notifier's row opens its page, and the back line returns here.
  await page.locator(`${PAGE} .h5-plugin-notifier[data-name="telegram"]`).click();
  await page.locator('.h5-plugin-page[data-page="telegram"] #h5-tg-state').waitFor();
  assert.equal(unmarked(await page.locator('.h5-plugin-page[data-page="telegram"] .h5-plugin-summary').textContent()), unmarked(state[0]), 'the same line on the notifier\u2019s own page');
  await settled(page);
  await shot(page, `${tag}-notifier`);
  await page.locator('.h5-plugin-page[data-page="telegram"] .h5-plugin-page-back').click();
  await page.locator('.h5-plugin-page[data-page="telegram"]').waitFor({ state: 'detached' });
  assert.equal(await page.locator(`${PAGE} .h5-plugin-notifier`).count(), 3);
  // An old link to the rules page, and a search result, land on the table.
  for (const id of ['notify-rules', 'plugin:rules', 'attention-calm']) {
    await page.evaluate(() => window.H5UI.actions.closeSettings());
    await page.waitForFunction(() => !document.getElementById('h5-settings'));
    await openAttention(page, id);
    const part = id === 'attention-calm' ? 'attention-calm' : 'notify-rules';
    await page.waitForFunction(sec => { const node = document.getElementById(`h5-sec-${sec}`); const box = node && (node.closest('.h5-plugin-page-body') && getComputedStyle(node.closest('.h5-plugin-page-body')).overflowY === 'auto' ? node.closest('.h5-plugin-page-body') : node.closest('.h5-settings-body')); if (!box) return false; const top = node.getBoundingClientRect().top - box.getBoundingClientRect().top; return Math.abs(top) < 40 || (top > 0 && top < box.clientHeight / 2 && box.scrollTop + box.clientHeight >= box.scrollHeight - 1); }, part); // at its top, or as far up as the page's end lets it
    assert.equal(await page.locator('.h5-plugin-page').count(), 1, id);
  }
  assert.deepEqual(errors, []);
  await context.close();
}

async function locked(browser) {
  const { context, page, errors } = await openPage(browser, { width: 1440, height: 900, locked: true });
  await openAttention(page);
  await page.locator('#h5-main-lock-note').waitFor();
  assert.ok(await page.locator(`${PAGE} fieldset.h5-main-locked #h5-sec-notify-rules`).count() === 1, 'the rules are locked');
  assert.equal(await page.locator(`${PAGE} fieldset.h5-main-locked #h5-sec-attention-calm`).count(), 1);
  await shot(page, 'desktop-locked');
  assert.deepEqual(errors, []);
  await context.close();
}

async function search(browser) {
  const { context, page, errors } = await openPage(browser, { width: 1440, height: 900 });
  await page.evaluate(() => window.H5UI.actions.openSettings(null));
  await page.locator('#h5-settings-search').fill('quiet hours');
  await page.locator('#h5-settings-result-attention-calm').click();
  await page.locator(`${PAGE} #h5-sec-attention-calm`).waitFor();
  assert.deepEqual(errors, []);
  await context.close();
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  try {
    for (const phone of [false, true]) for (const zh of [false, true]) await run(browser, { phone, zh });
    await search(browser);
    await locked(browser);
    console.log('h5 settings attention: ok');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
