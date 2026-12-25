// Browser test of the T-Attention notifier settings (scripts/h5-shell/NotifierSettings.jsx) on a phone-sized page, reached through the plugin list:
// the Telegram login steps (api_id / api_hash / phone -> code -> 2FA password, and the QR login: the code from the server, its refresh, polling only while
// Telegram's page is open, a login left half way shown on the row and again on the page, the 2FA password after the scan), account 2 (the ring time is in the manifest form, PluginConfigForm, not here), the test buttons, the rules (mode per status, delay,
// quiet hours, limits, page address, the agent messages switch of tcli notify, agent messages in the recent list) and that secret fields are never filled
// from the server; the email notifier: only the modes it allows (no call) in the rules, and its manifest form (Gmail / 163 / other SMTP server:
// provider help with a link, the server fields only for "Other SMTP server"). The server is a fake fetch.
const { chromium } = require('playwright');
const { addShell } = require('./h5-shell-test-script.cjs');
const { openGroup: openSettingsGroup, backToList, groupShown, wideLayout, listedTitles, openPluginPage } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
// H5_TEST_WIDTH: the viewport width (390 by default; run it with 320 too).
const WIDTH = Number(process.env.H5_TEST_WIDTH) || 390;
const { checkManifest } = require(path.join(root, 'services/attention-notify.js'));
const EMAIL_SCHEMA = checkManifest(JSON.parse(fs.readFileSync(path.join(root, 'plugins/notifiers/email/manifest.json'), 'utf8'))).config;
const WIDGET_SCHEMA = checkManifest(JSON.parse(fs.readFileSync(path.join(root, 'plugins/notifiers/widget/manifest.json'), 'utf8'))).config;
const WIDGET_OFF = require('../plugins/notifiers/widget').NOT_READY.off;
const html = fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, '');

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 800 }, hasTouch: true });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('http://app.test/', route => route.fulfill({ contentType: 'text/html', body: html }));
    await page.goto('http://app.test/');
    await page.addStyleTag({ content: fs.readFileSync(path.join(root, 'public/css/h5.css'), 'utf8') });
    await page.evaluate(([emailSchema, widgetSchema, widgetOff]) => {
      window.calls = [];
      window.widgetConfig = { name: 'widget', enabled: true, schema: widgetSchema, test: true, customUi: null, values: { seconds: '8' } };
      window.widgetOff = widgetOff;
      window.androidConfig = { name: 'android', enabled: true, schema: [], test: true, customUi: 'android', values: {} };
      window.androidPhones = [{ name: 'Pixel 8', app_version: '2.216.0', connected: true, last_seen: new Date().toISOString() }, { name: 'Old tablet', app_version: '2.215.0', connected: false, last_seen: new Date(Date.now() - 3 * 3600 * 1000).toISOString() }];
      window.emailConfig = { name: 'email', enabled: true, schema: emailSchema, test: true, customUi: null, values: { provider: 'gmail', fromName: 'T-Agent', security: 'ssl', password: { set: false } } };
      setInterval(() => { const accept = document.getElementById('h5-confirm-accept'); if (accept) accept.click(); }, 20); // the one confirm dialog (Confirm.jsx) is accepted at once
      const rules = { statuses: ['waiting_user', 'failed', 'review'], modes: {}, messageDelayMinutes: 3, callDelayMinutes: 0, quietHours: { enabled: false, start: '22:00', end: '08:00', timeZone: '' }, rateLimit: { message: 20, call: 6 }, publicUrl: '', agentMessages: true };
      window.server = { recent: [{ at: '2026-11-12T10:08:00.000Z', notifier: 'android', item_id: 6, status: 'waiting_user', mode: 'call', outcome: 'relayed', via: 'T01', detail: 'call_sent' }, { at: '2026-11-12T10:07:00.000Z', notifier: 'android', item_id: 6, status: 'waiting_user', mode: 'call', outcome: 'relayed', via: 'K01', detail: 'fallback_sent' }, { at: '2026-11-12T10:06:00.000Z', notifier: 'android', item_id: 7, status: 'waiting_user', mode: 'call', outcome: 'call_failed', detail: 'The Android app needs an update before it can ring' }, { at: '2026-11-12T10:05:00.000Z', notifier: 'telegram', item_id: null, kind: 'direct', mode: 'message', outcome: 'duplicate' }, { at: '2026-11-12T10:04:00.000Z', notifier: 'telegram', item_id: null, kind: 'direct', mode: 'message', outcome: 'relayed', via: 'T01', detail: 'sent' }, { at: '2026-11-12T10:03:00.000Z', notifier: 'telegram', item_id: 5, status: 'waiting_user', mode: 'message', outcome: 'cancelled', detail: 'the status changed' }, { at: '2026-11-12T10:01:00.000Z', notifier: 'telegram', item_id: 5, status: 'waiting_user', mode: 'message', outcome: 'message_scheduled', detail: '3 min' }, { at: '2026-11-12T10:00:00.000Z', notifier: 'telegram', item_id: 4, status: 'review', mode: 'message', outcome: 'foreground', detail: 'the session is open on screen' }], rules, tg: { loggedIn: false, step: 'none', apiId: null, hasApiHash: false, phone: '', account: null, target: null, callSeconds: 30 } };
      const view = () => ({ rules: server.rules, statuses: ['todo', 'working', 'waiting_user', 'review', 'done', 'failed', 'cancelled'], modes: ['message', 'call', 'off'], notifiers: [{ name: 'telegram', label: 'Telegram', configFields: [], status: server.tg }, { name: 'email', label: 'Email', configFields: [], modes: ['message', 'off'], status: { configured: false, summary: 'Not set up' } }, { name: 'android', label: 'Android app', configFields: [], modes: ['message', 'call', 'off'], status: { configured: true, summary: 'Pixel 8 is connected' } }], recent: server.recent || [] });
      window.svgOf = n => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="${n}" height="10" fill="#000"/></svg>`;
      window.fetch = async (url, options = {}) => {
        const method = options.method || 'GET';
        const body = options.body ? JSON.parse(options.body) : undefined;
        calls.push({ method, url, body });
        const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
        const tg = server.tg;
        if (url.startsWith('/api/system/')) return reply({});
        // The rest of the Settings group "T-Attention" (the notifier settings are drawn in its slot) and the list for the row 2 badge.
        if (url === '/api/attention/tokens') return reply({ tokens: [] });
        if (url === '/api/attention/plugins') return reply({ listeners: [], notifiers: [{ name: 'telegram', version: '1.0.0', description: 'Telegram', loaded: true, error: null, enabled: true, configured: server.tg.loggedIn, summary: server.tg.loggedIn ? 'Logged in as Account One' : 'Not logged in', statuses: {}, settings: true, test: true, customUi: 'telegram' }, { name: 'email', version: '1.0.0', description: 'Email', loaded: true, error: null, enabled: true, configured: true, summary: 'Sends to me@example.com', statuses: {}, settings: true, test: true, customUi: null }, { name: 'widget', version: '1.0.0', description: 'Shows T-Attention messages as a bubble beside the T-Attention desktop window on this Mac.', loaded: true, error: null, enabled: true, configured: false, summary: widgetOff, statuses: {}, settings: true, test: true, customUi: null }, { name: 'android', version: '1.0.0', description: 'Shows T-Attention messages as notifications in the T-Agent Android app.', loaded: true, error: null, enabled: true, configured: true, summary: 'Pixel 8 is connected', statuses: {}, settings: false, test: true, customUi: 'android' }] });
        if (url === '/api/attention/plugins/widget/config' && method === 'GET') return reply(widgetConfig);
        if (url === '/api/attention/plugins/widget/config' && method === 'PUT') { widgetConfig.values = { ...widgetConfig.values, ...(body.values || {}) }; return reply(widgetConfig); }
        if (url === '/api/attention/plugins/widget/test') return reply({ ok: false, message: widgetOff });
        if (url === '/api/attention/plugins/android/config' && method === 'GET') return reply(androidConfig);
        if (url === '/api/attention/plugins/android/config' && method === 'PUT') { androidConfig.enabled = body.enabled !== undefined ? body.enabled : androidConfig.enabled; return reply(androidConfig); }
        if (url === '/api/attention-notify/android/test') return reply(body.kind === 'call' ? { ok: true, outcome: 'call_sent', message: 'Test call sent to the Android app' } : { ok: true, outcome: 'sent' });
        if (url === '/api/attention/plugins/android/test') return reply({ ok: true, message: 'Test notification sent to the Android app' });
        if (url === '/api/android-notices/devices') return reply({ devices: androidPhones });
        if (url === '/api/attention/plugins/email/config' && method === 'GET') return reply(emailConfig);
        if (url === '/api/attention/plugins/email/config' && method === 'PUT') { const { password, ...rest } = body.values || {}; emailConfig.values = { ...emailConfig.values, ...rest, password: { set: Boolean(password) || emailConfig.values.password.set } }; return reply(emailConfig); }
        if (url === '/api/attention/plugins/telegram/config') return reply({ name: 'telegram', enabled: true, schema: [], test: true, customUi: 'telegram', values: {} });
        if (url === '/api/attention/settings/summary') return reply({ enabled: false, provider: 'deepseek', model: '', providers: [{ id: 'deepseek', label: 'DeepSeek', hasApiKey: false, model: 'deepseek-chat' }] });
        if (url.startsWith('/api/attention') && !url.startsWith('/api/attention-notify')) return reply({ items: [], host: 'mac' });
        if (url === '/api/attention-notify/config' && method === 'GET') return reply(view());
        if (url === '/api/attention-notify/config' && method === 'PUT') { server.rules = { ...server.rules, ...body, modes: body.modes }; return reply(view()); }
        if (url === '/api/attention-notify/telegram/start') { Object.assign(tg, { step: 'code', apiId: Number(body.api_id), phone: '+86*********78' }); return reply({ ...tg, codeVia: 'app' }); }
        if (url === '/api/attention-notify/telegram/verify') { if (body.code !== '24680') return reply({ error: 'The code is wrong' }, 502); tg.step = 'password'; return reply(tg); }
        if (url === '/api/attention-notify/telegram/qr/start') { Object.assign(tg, { step: 'qr', apiId: Number(body.api_id) }); server.qr = { step: 'qr', url: 'tg://login?token=AAA', svg: svgOf(1) }; return reply({ ...tg, ...server.qr }); }
        if (url === '/api/attention-notify/telegram/qr/status') { if (server.qr.step !== 'qr') tg.step = server.qr.step; return reply({ ...tg, ...server.qr }); }
        if (url === '/api/attention-notify/telegram/cancel') { tg.step = 'none'; return reply(tg); }
        if (url === '/api/attention-notify/telegram/password') { Object.assign(tg, { step: 'done', loggedIn: true, hasApiHash: true, account: { id: '1', name: 'Account One', username: 'acc_one' } }); return reply(tg); }
        if (url === '/api/attention-notify/telegram/config') { tg.target = body.target ? { input: body.target.replace(/^@/, ''), name: 'Account Two', username: 'acc_two' } : null; tg.callSeconds = body.callSeconds; return reply(tg); }
        if (url === '/api/attention-notify/telegram/test') return reply({ ok: true, outcome: body.kind === 'call' ? 'timeout' : 'sent' });
        if (url === '/api/attention-notify/telegram/logout') { server.tg = { loggedIn: false, step: 'none', apiId: null, hasApiHash: false, phone: '', account: null, target: null, callSeconds: 30 }; return reply(server.tg); }
        throw new Error(`unexpected ${method} ${url}`);
      };
    }, [EMAIL_SCHEMA, WIDGET_SCHEMA, WIDGET_OFF]);
    await addShell(page);
    // h5.js (not loaded here) registers this: a notifier's page leads to "When to tell me" with it.
    await page.evaluate(() => { window.H5UI.actions.openSettings = id => window.H5UI.set({ settingsOpen: true, settingsTarget: id ? { id, seq: Date.now() } : null }); });
    await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
    await page.locator('#h5-settings').waitFor({ state: 'visible' });
    const puts = () => page.evaluate(() => window.calls.filter(call => call.url === '/api/attention-notify/config' && call.method === 'PUT').map(call => call.body));
    // A choice is saved when it is made: the next one is made once the request of this one was sent and its answer read (the controls are free again).
    const sent = async count => {
      await page.waitForFunction(n => window.calls.filter(call => call.url === '/api/attention-notify/config' && call.method === 'PUT').length === n, count);
      await page.waitForFunction(() => !document.querySelector('#h5-sec-notify-rules .Mui-disabled, #h5-sec-attention-calm .Mui-disabled'));
      return (await puts()).at(-1);
    };
    // A phone's event row opens its choices in place; the table of a wider page shows them at once.
    const cell = async (notifier, status) => {
      const box = page.locator(`#h5-notify-mode-${notifier}-${status}`);
      if (!await box.isVisible()) await page.locator(`.h5-rule-event[data-status="${status}"] .h5-row-line`).click();
      await box.waitFor({ state: 'visible' });
      return box;
    };
    const choose = async (notifier, status, mode) => {
      await (await cell(notifier, status)).click();
      await page.locator(`[role="listbox"] li[data-value="${mode}"]`).click();
      await page.locator('[role="listbox"]').waitFor({ state: 'detached' });
    };
    const choices = async (notifier, status) => {
      await (await cell(notifier, status)).click();
      const list = await page.locator('[role="listbox"] li').evaluateAll(nodes => nodes.map(node => [node.dataset.value, node.textContent]));
      await page.keyboard.press('Escape');
      await page.locator('[role="listbox"]').waitFor({ state: 'detached' });
      return list;
    };
    const notifyCalls = () => page.evaluate(() => window.calls.filter(call => call.url.startsWith('/api/attention-notify')));
    assert.equal((await notifyCalls()).length, 0, 'nothing is read before the group opens');
    // The notifiers are listed in T-Attention's page of the Plugin market; each opens its own page on top of it.
    await openPluginPage(page, 'feature:attention');
    // The list: a row for Telegram, no form; the rules of the table are read with the page.
    const telegramRow = page.locator('#h5-plugins-notifiers .h5-plugin-notifier[data-name="telegram"]');
    await telegramRow.waitFor({ state: 'visible' });
    assert.equal(await page.locator('#h5-plugins-notifiers input, #h5-plugins-notifiers select, #h5-plugins-notifiers textarea, #h5-tg-qr').count(), 0, 'no config fields on the list');
    assert.equal(await telegramRow.locator('.h5-plugin-summary').textContent(), 'Not logged in');
    assert.equal(await page.locator('#h5-notifier-settings').count(), 0);
    await page.locator('#h5-sec-notify-rules .h5-row').first().waitFor();
    assert.deepEqual((await notifyCalls()).map(call => `${call.method} ${call.url}`), ['GET /api/attention-notify/config'], 'the page reads the rules, no notifier page is read');
    // Telegram's page: the login is here; it is read now.
    const back = () => page.locator('.h5-plugin-page-back').last();
    await telegramRow.tap();
    await page.locator('#h5-tg-apiid').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.h5-plugin-page[data-name="telegram"] .h5-plugin-page-title').textContent(), 'Telegram');
    assert.equal(await page.locator('#h5-notifier-settings').count(), 1, 'drawn once');
    assert.equal(await page.locator('#h5-set-notify').count(), 0, 'and no group of its own');
    assert.equal((await notifyCalls())[0].url, '/api/attention-notify/config');
    assert.equal(await page.locator('#h5-tg-state').textContent(), 'Not logged in');
    // The api_id / api_hash help: the link and four steps. The QR login comes first; the phone login is one tap away.
    assert.equal(await page.getAttribute('#h5-tg-api-link', 'href'), 'https://my.telegram.org/apps');
    assert.equal(await page.locator('#h5-tg-api-help li').count(), 4);
    assert.equal(await page.locator('#h5-tg-qr-start').isVisible(), true);
    assert.equal(await page.locator('#h5-tg-phone').count(), 0);
    // Step 1: api_id, api_hash, phone.
    await page.fill('#h5-tg-apiid', '12345');
    await page.fill('#h5-tg-apihash', '0123456789abcdef0123456789abcdef');
    await page.locator('#h5-tg-use-phone').click();
    await page.fill('#h5-tg-phone', '+8613800000078');
    await page.locator('#h5-tg-start').click();
    await page.locator('#h5-tg-code').waitFor({ state: 'visible' });
    assert.match(await page.locator('#h5-tg-feedback').textContent(), /Code sent to your Telegram app/);
    assert.deepEqual((await notifyCalls()).find(call => call.url.endsWith('/start')).body, { api_id: '12345', api_hash: '0123456789abcdef0123456789abcdef', phone: '+8613800000078' });
    // Step 2: a wrong code shows the error, the right one asks for the password.
    await page.fill('#h5-tg-code', '11111');
    await page.locator('#h5-tg-verify').click();
    await page.waitForFunction(() => /The code is wrong/.test(document.querySelector('#h5-tg-feedback').textContent));
    await page.fill('#h5-tg-code', '24680');
    await page.locator('#h5-tg-verify').click();
    await page.locator('#h5-tg-password').waitFor({ state: 'visible' });
    await page.fill('#h5-tg-password', 'pw');
    await page.locator('#h5-tg-password-send').click();
    await page.locator('#h5-tg-target').waitFor({ state: 'visible' });
    assert.match(await page.locator('#h5-tg-state').textContent(), /Account One \(@acc_one\)/);
    assert.equal(await page.locator('#h5-tg-apihash').count(), 0, 'the login fields are gone once logged in');
    assert.equal(await page.locator('#h5-tg-test').isDisabled(), true, 'no test before account 2 is chosen');
    // Account 2 (no ring time field here any more: it is in the plugin's manifest form); then the test buttons.
    await page.fill('#h5-tg-target', '@acc_two');
    assert.equal(await page.locator('#h5-tg-seconds').count(), 0, 'the old ring time field is gone');
    await page.locator('#h5-tg-save').click();
    await page.waitForFunction(() => /Account Two/.test(document.querySelector('#h5-tg-target-state').textContent));
    assert.deepEqual((await notifyCalls()).find(call => call.url.endsWith('/telegram/config')).body, { target: '@acc_two' });
    assert.equal(await page.inputValue('#h5-tg-target'), 'acc_two', 'the saved target is echoed');
    await page.locator('#h5-tg-test').click();
    await page.waitForFunction(() => /Test message sent/.test(document.querySelector('#h5-tg-feedback').textContent));
    await page.locator('#h5-tg-test-call').click();
    await page.waitForFunction(() => /Rang, no answer/.test(document.querySelector('#h5-tg-feedback').textContent));
    // The rules are on T-Attention's page: the button of the plugin's page goes back there, to "When to tell me".
    await page.locator('.h5-plugin-page[data-name="telegram"] .h5-plugin-config-rules').click();
    await page.locator('.h5-plugin-page[data-name="telegram"]').waitFor({ state: 'detached' });
    await page.locator('#h5-sec-notify-rules').waitFor();
    assert.equal(await page.locator('.h5-plugin-page').count(), 1, 'only T-Attention\'s page');
    assert.equal(await page.locator('#h5-notify-foreground').textContent(), 'No message while the session is open on a screen you used in the last 5 minutes.');
    // The statuses read as what happened: finished (review), needs you, failed; each choice is named by its event and notifier.
    for (const [status, label] of [['review', 'Finished (ready for review)'], ['waiting_user', 'Needs you'], ['failed', 'Failed']]) {
      assert.equal(await (await cell('telegram', status)).getAttribute('aria-label'), `${label}: Telegram`);
    }
    // What was sent lately is a row that opens. A skip because the session was on screen is named.
    assert.equal(await page.locator('#h5-notify-recent').textContent().then(text => text.includes('#4 Finished (ready for review) · Skipped: the session was open on screen')), true);
    // A message that waited and was dropped is named too.
    const recentText = await page.locator('#h5-notify-recent').textContent();
    assert.ok(recentText.includes('#5 Needs you · Message planned'), recentText);
    assert.ok(recentText.includes('#5 Needs you · Not sent: it changed before the wait ended'), recentText);
    // A direct message of an agent session (tcli notify) is named as such, without an item number, with its own dedupe text.
    assert.ok(recentText.includes('Agent message · Sent through the sender device · Through T01'), recentText);
    assert.ok(recentText.includes('Agent message · Skipped: the same message was sent less than a minute ago'), recentText);
    assert.ok(!recentText.includes('#null'), recentText);
    // A call of the Android app: what the sender did with it (it rang, or it became a message), and why a call did not happen.
    assert.ok(recentText.includes('#6 Needs you · Sent through the sender device (Call sent to the phone) · Through T01'), recentText);
    assert.ok(recentText.includes('#6 Needs you · Sent through the sender device (Sent as a message (the call failed)) · Through K01'), recentText);
    assert.ok(recentText.includes('#7 Needs you · Call failed (The Android app needs an update before it can ring)'), recentText);
    // The agent messages switch and the wait before a message: echoed from the rules, with their dim lines.
    assert.equal(await page.locator('#h5-notify-agent-messages').isChecked(), true);
    assert.equal(await page.inputValue('#h5-notify-message-delay'), '3');
    assert.match(await page.locator('#h5-notify-message-delay-desc').textContent(), /also for "Needs you"/);
    // Rules: the defaults are echoed (three statuses send a message, the others are off), then each change is saved at once with the whole set.
    assert.equal(await (await cell('telegram', 'waiting_user')).textContent(), 'Message');
    assert.equal(await (await cell('telegram', 'done')).textContent(), 'Off');
    await choose('telegram', 'waiting_user', 'call');
    assert.equal((await sent(1)).modes.telegram.waiting_user, 'call');
    await choose('telegram', 'review', 'off');
    await sent(2);
    await choose('email', 'review', 'off');
    await sent(3);
    await choose('android', 'review', 'off');
    let saved = await sent(4);
    assert.deepEqual(saved.statuses, ['waiting_user', 'failed'], 'a status that is off for every notifier is left out');
    await page.fill('#h5-notify-delay', '5');
    await page.locator('#h5-notify-delay').press('Enter');
    assert.equal((await sent(5)).callDelayMinutes, '5');
    await page.fill('#h5-notify-message-delay', '10');
    await page.locator('#h5-notify-message-delay').press('Enter');
    await sent(6);
    await page.locator('#h5-notify-quiet').check();
    await sent(7);
    await page.fill('#h5-notify-quiet-start', '23:00');
    await page.locator('#h5-notify-quiet-start').press('Enter');
    await sent(8);
    await page.fill('#h5-notify-limit-calls', '3');
    await page.locator('#h5-notify-limit-calls').press('Enter');
    await sent(9);
    await page.locator('#h5-notify-public-url-title').click();
    await page.fill('#h5-notify-public-url', 'https://t.example.com');
    await page.locator('#h5-notify-public-url-save').click();
    await sent(10);
    await page.locator('#h5-notify-agent-messages').uncheck();
    saved = await sent(11);
    assert.equal(saved.modes.telegram.waiting_user, 'call');
    assert.equal(saved.modes.telegram.review, 'off');
    assert.equal(saved.callDelayMinutes, '5');
    assert.equal(saved.messageDelayMinutes, '10');
    assert.equal(saved.quietHours.enabled, true);
    assert.equal(saved.quietHours.start, '23:00');
    assert.ok(saved.quietHours.timeZone, 'the browser time zone is sent');
    assert.deepEqual(saved.rateLimit, { message: '20', call: '3' });
    assert.equal(saved.publicUrl, 'https://t.example.com');
    assert.equal(saved.agentMessages, false);
    assert.equal(saved.quietHours.end, '08:00', 'the fields the page did not change are echoed and sent as they were');
    assert.equal(await page.locator('#h5-notify-agent-messages').isChecked(), false, 'the saved value is echoed');
    // Email cannot ring: its choices are only Message and Off, and its modes are saved with the others.
    assert.deepEqual((await choices('email', 'waiting_user')).map(option => option[0]), ['message', 'off']);
    assert.deepEqual((await choices('telegram', 'waiting_user')).map(option => option[0]), ['message', 'call', 'off']);
    assert.equal(saved.modes.email.waiting_user, 'message');
    assert.equal(saved.modes.email.done, 'off');
    // The Android app can ring: its choices are Message, Call and Off (what its manifest allows), with the hint that says what Call does there.
    assert.deepEqual(await choices('android', 'waiting_user'), [['message', 'Message'], ['call', 'Call'], ['off', 'Off']]);
    assert.match(await page.locator('#h5-notify-android-call').textContent(), /^Call for the Android app rings like a phone call on the phone and shows over the lock screen/);
    assert.equal(saved.modes.android.waiting_user, 'message');
    await choose('android', 'waiting_user', 'call');
    assert.equal((await sent(12)).modes.android.waiting_user, 'call');
    await choose('android', 'waiting_user', 'message');
    await sent(13);
    // A later change keeps the delay and the quiet hours echoed from the rules.
    await choose('email', 'failed', 'off');
    const again = await sent(14);
    assert.equal(again.callDelayMinutes, '5');
    assert.deepEqual([again.quietHours.enabled, again.quietHours.start, again.quietHours.end], [true, '23:00', '08:00']);
    assert.equal(again.modes.email.failed, 'off');
    assert.equal(again.modes.telegram.failed, 'message');
    assert.equal(again.agentMessages, false, 'the agent switch is echoed too');
    await telegramRow.tap();
    await page.locator('#h5-tg-logout').waitFor();
    // Log out.
    await page.locator('#h5-tg-logout').click();
    await page.locator('#h5-tg-apiid').waitFor({ state: 'visible' });
    assert.equal(await page.inputValue('#h5-tg-apihash'), '', 'secret fields are never filled');
    // QR login: the server-rendered code is shown with the steps, refreshed by polling, not polled while the group is folded, then the 2FA password.
    const qrCalls = async () => (await notifyCalls()).filter(call => call.url.endsWith('/qr/status')).length;
    await page.fill('#h5-tg-apiid', '12345');
    await page.fill('#h5-tg-apihash', '0123456789abcdef0123456789abcdef');
    // The page was opened again, so it offers the QR code first.
    await page.locator('#h5-tg-qr-start').click();
    await page.locator('#h5-tg-qr img').waitFor({ state: 'visible' });
    assert.deepEqual((await notifyCalls()).find(call => call.url.endsWith('/qr/start')).body, { api_id: '12345', api_hash: '0123456789abcdef0123456789abcdef' });
    assert.equal(await page.getAttribute('#h5-tg-qr img', 'data-url'), 'tg://login?token=AAA');
    assert.match(await page.getAttribute('#h5-tg-qr img', 'src'), /^data:image\/svg\+xml;charset=utf-8,%3Csvg/);
    assert.equal(await page.locator('#h5-tg-qr-steps').textContent(), 'Open Telegram on the phone of account 1 \u2192 Settings \u2192 Devices \u2192 Link Desktop Device \u2192 scan this code');
    assert.equal(await page.locator('#h5-tg-apiid').count(), 0, 'the login fields are hidden while the QR is shown');
    await page.evaluate(() => { server.qr = { step: 'qr', url: 'tg://login?token=BBB', svg: svgOf(2) }; });
    await page.waitForFunction(() => document.querySelector('#h5-tg-qr img').dataset.url === 'tg://login?token=BBB', null, { timeout: 5000 });
    const box = await page.locator('#h5-tg-qr').boundingBox();
    assert.ok(box.width >= 200 && box.x >= 16 && box.x + box.width <= WIDTH - 16, `the QR fits the phone width: ${JSON.stringify(box)}`);
    // Leaving the page ends the polling; the row says that a login is under way, and the page shows the current code again.
    await back().tap();
    await page.locator('.h5-plugin-page:not([data-name="feature:attention"])').waitFor({ state: 'detached' });
    await page.waitForTimeout(600);
    const left = await qrCalls();
    await page.waitForTimeout(4500);
    assert.equal(await qrCalls(), left, 'no polling while the page is closed');
    assert.deepEqual(await telegramRow.locator('.h5-notifier-state', { hasText: 'Login in progress' }).allTextContents(), ['Login in progress'], 'the row shows the login left half way');
    await telegramRow.tap();
    await page.locator('#h5-tg-qr img').waitFor({ state: 'visible' });
    await page.waitForFunction(n => window.calls.filter(call => call.url.endsWith('/qr/status')).length > n, left);
    assert.equal(await page.getAttribute('#h5-tg-qr img', 'data-url'), 'tg://login?token=BBB', 'the login is still there');
    // After the scan the server asks for the 2FA password.
    await page.evaluate(() => { server.qr = { step: 'password' }; });
    await page.locator('#h5-tg-password').waitFor({ state: 'visible', timeout: 5000 });
    assert.match(await page.locator('#h5-tg-feedback').textContent(), /two-step verification password/);
    const settled = await qrCalls();
    await page.fill('#h5-tg-password', 'pw');
    await page.locator('#h5-tg-password-send').click();
    await page.locator('#h5-tg-target').waitFor({ state: 'visible' });
    await page.waitForTimeout(2500);
    assert.equal(await qrCalls(), settled, 'polling stops when the QR step ends');
    // The email page: the manifest form. Gmail first, with its app password steps and a link; the server fields only for another SMTP server.
    await back().tap();
    await page.locator('.h5-plugin-page:not([data-name="feature:attention"])').waitFor({ state: 'detached' });
    await page.locator('#h5-plugins-notifiers .h5-plugin-notifier[data-name="email"]').tap();
    await page.locator('#h5-plugin-config-email-provider').waitFor({ state: 'visible' });
    assert.equal(await page.inputValue('#h5-plugin-config-email-provider'), 'gmail');
    const emailForm = page.locator('.h5-plugin-config[data-name="email"]');
    const providerHelp = page.locator('#h5-plugin-config-email-provider-helper-text');
    assert.match(await providerHelp.textContent(), /2-Step Verification/);
    assert.equal(await providerHelp.locator('a').getAttribute('href'), 'https://myaccount.google.com/apppasswords');
    assert.equal(await providerHelp.locator('a').getAttribute('target'), '_blank');
    for (const key of ['host', 'port', 'security']) assert.equal(await page.locator(`#h5-plugin-config-email-${key}`).count(), 0, `${key} is hidden for Gmail`);
    assert.equal(await page.inputValue('#h5-plugin-config-email-password'), '', 'the password field starts empty');
    await page.selectOption('#h5-plugin-config-email-provider', '163');
    assert.match(await providerHelp.textContent(), /authorization code/);
    assert.equal(await providerHelp.locator('a').count(), 0);
    assert.equal(await page.locator('#h5-plugin-config-email-host').count(), 0, 'still hidden for 163');
    await page.selectOption('#h5-plugin-config-email-provider', 'custom');
    await page.locator('#h5-plugin-config-email-host').waitFor({ state: 'visible' });
    assert.equal(await page.inputValue('#h5-plugin-config-email-security'), 'ssl');
    assert.equal(await page.locator('#h5-plugin-config-email-port').count(), 1);
    // A required field that is shown is checked: the host stays optional in the schema, the address is required.
    await emailForm.locator('.h5-plugin-config-save').tap();
    await page.locator('#h5-plugin-config-feedback-email', { hasText: 'Sender email address is required' }).waitFor();
    await page.fill('#h5-plugin-config-email-address', 'me@example.com');
    await page.fill('#h5-plugin-config-email-password', 'app-password-1');
    await page.fill('#h5-plugin-config-email-host', 'smtp.example.com');
    await page.selectOption('#h5-plugin-config-email-security', 'starttls');
    await emailForm.locator('.h5-plugin-config-save').tap();
    await page.locator('#h5-plugin-config-feedback-email', { hasText: 'Saved' }).waitFor();
    const emailSave = (await page.evaluate(() => window.calls.filter(call => call.url === '/api/attention/plugins/email/config' && call.method === 'PUT'))).at(-1).body.values;
    assert.deepEqual([emailSave.provider, emailSave.address, emailSave.password, emailSave.host, emailSave.security, emailSave.port], ['custom', 'me@example.com', 'app-password-1', 'smtp.example.com', 'starttls', '']);
    assert.equal(await page.inputValue('#h5-plugin-config-email-password'), '', 'the saved password is not shown again');
    assert.equal(await page.getAttribute('#h5-plugin-config-email-password', 'placeholder'), 'Saved; leave empty to keep it');
    const formBox = await emailForm.boundingBox();
    assert.ok(formBox.x >= 0 && formBox.x + formBox.width <= WIDTH, `the form fits the phone width: ${JSON.stringify(formBox)}`);
    // The desktop window page: why it is not ready, the "Show for" choice and a test that says why it cannot send.
    await back().tap();
    await page.locator('.h5-plugin-page:not([data-name="feature:attention"])').waitFor({ state: 'detached' });
    const widgetRow = page.locator('#h5-plugins-notifiers .h5-plugin-notifier[data-name="widget"]');
    assert.match(await widgetRow.textContent(), /Turn on the desktop window/);
    await widgetRow.tap();
    await page.locator('#h5-plugin-config-widget-seconds').waitFor({ state: 'visible' });
    assert.equal(await page.inputValue('#h5-plugin-config-widget-seconds'), '8');
    assert.deepEqual(await page.locator('#h5-plugin-config-widget-seconds option').evaluateAll(options => options.map(option => [option.value, option.textContent])), [['5', '5 seconds'], ['8', '8 seconds'], ['15', '15 seconds'], ['30', '30 seconds'], ['0', 'Until I close it']]);
    await page.selectOption('#h5-plugin-config-widget-seconds', '0');
    const widgetForm = page.locator('.h5-plugin-config[data-name="widget"]');
    await widgetForm.locator('.h5-plugin-config-save').tap();
    await page.locator('#h5-plugin-config-feedback-widget', { hasText: 'Saved' }).waitFor();
    const widgetSave = (await page.evaluate(() => window.calls.filter(call => call.url === '/api/attention/plugins/widget/config' && call.method === 'PUT'))).at(-1).body.values;
    assert.equal(widgetSave.seconds, '0');
    await widgetForm.locator('.h5-plugin-config-test').tap();
    await page.locator('#h5-plugin-config-feedback-widget', { hasText: 'Turn on the desktop window in Settings' }).waitFor();
    // The Android app page: its row says who is connected; the page lists the phones (device name, app version, connected now or last seen), the switch and the Test.
    await back().tap();
    await page.locator('.h5-plugin-page:not([data-name="feature:attention"])').waitFor({ state: 'detached' });
    const androidRow = page.locator('#h5-plugins-notifiers .h5-plugin-notifier[data-name="android"]');
    assert.match(await androidRow.textContent(), /Pixel 8 is connected/);
    await androidRow.tap();
    await page.locator('#h5-android-phones .h5-android-phone').first().waitFor({ state: 'visible' });
    const phones = await page.locator('#h5-android-phones .h5-android-phone').evaluateAll(rows => rows.map(row => [row.dataset.name, row.dataset.connected, row.querySelector('.h5-android-phone-line').textContent]));
    assert.deepEqual(phones, [['Pixel 8', 'true', 'App version 2.216.0 · connected now'], ['Old tablet', 'false', 'App version 2.215.0 · last seen 3 h ago']]);
    assert.equal(await page.locator('#h5-android-phones .h5-android-phone-chip').count(), 1, 'only the connected phone has the chip');
    assert.equal(await page.locator('#h5-plugin-enabled-android').isChecked(), true);
    assert.equal(await page.locator('.h5-plugin-config[data-name="android"] .h5-plugin-config-save').count(), 0, 'no form: nothing to save');
    await page.locator('.h5-plugin-config[data-name="android"] .h5-plugin-config-test').tap();
    await page.locator('#h5-plugin-config-feedback-android', { hasText: 'Test notification sent to the Android app' }).waitFor();
    // "Test call": a test call through the notifier's own test route, answered in the card.
    await page.locator('#h5-android-test-call').tap();
    await page.locator('#h5-android-test-call-feedback', { hasText: 'Test call sent to the Android app' }).waitFor();
    assert.deepEqual((await page.evaluate(() => window.calls.filter(call => call.url === '/api/attention-notify/android/test'))).map(call => call.body), [{ kind: 'call' }]);
    const androidBox = await page.locator('#h5-android-phones').boundingBox();
    assert.ok(androidBox.x >= 0 && androidBox.x + androidBox.width <= WIDTH, `the phones fit the phone width: ${JSON.stringify(androidBox)}`);
    assert.deepEqual(errors, []);
    console.log('h5 notifier settings: ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
