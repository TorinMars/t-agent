// Browser test of the settings groups on a phone (the Material UI shell, scripts/h5-shell/Settings.jsx): the group list, then Info (working
// directory), Alibaba Cloud and Tencent Cloud (image upload), Translation (with voice input), the remote access part of Connection → Advanced, and Account and security, each on its own page. The
// computer layout, the order, the aliases of the old group ids, 320 / 390 px and Chinese are in scripts/test-h5-settings-layout-browser.cjs.
const { chromium } = require('playwright');
const { addShell } = require('./h5-shell-test-script.cjs');
const { openRow, openGroup: openSettingsGroup, listedTitles } = require('./settings-test-helper.cjs');
const { answerConfirm } = require('./h5-confirm-helper.cjs');
const { backToList } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, '');

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 }, hasTouch: true });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('http://app.test/', route => route.fulfill({ contentType: 'text/html', body: html }));
    await page.goto('http://app.test/');
    await page.addScriptTag({ path: path.join(root, 'public/js/oss-direct.js') }); // the page's own script (stripped above): "Test upload" explains a refusal with its `explain`
    await page.addStyleTag({ content: fs.readFileSync(path.join(root, 'public/css/h5.css'), 'utf8') });
    await page.evaluate(() => {
      window.calls = [];
      window.makeTr = () => ({ provider: 'deepseek', providers: { deepseek: { label: 'DeepSeek', hasApiKey: true, has_key: true, key_from: 'deepseek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' }, glm: { label: 'GLM', hasApiKey: false, has_key: false, key_from: null, baseUrl: 'https://glm.example/v4', model: 'glm-4' } } });
      window.makeVi = () => ({ keySource: 'none', has_key: false, key_from: null, region: 'cn', regions: { cn: { label: 'China', endpoint: 'wss://cn.example/ws' }, intl: { label: 'International', endpoint: 'wss://intl.example/ws' } }, language: 'zh', languages: { zh: 'Chinese', en: 'English' }, model: 'asr-1', noiseThreshold: null, hotwords: '', vocabularyId: '', endpoint: '' });
      window.state = { tr: makeTr(), vi: makeVi(), work_dir: null, mode: 'remote', oss: { uploadProvider: '', providers: { oss: { region: 'oss-cn-hangzhou', bucket: 'b1', accessKeyId: 'id1', prefix: 'p/', publicBaseUrl: '', hasAccessKeySecret: true }, cos: { region: '', bucket: '', accessKeyId: '', prefix: '', publicBaseUrl: '', hasAccessKeySecret: false } } } };
      // The server's side of /api/oss/config (services/oss-images.js): both services kept, one (or none) used for upload.
      window.ossView = () => ({ ...state.oss, enabled: Boolean(state.oss.uploadProvider) });
      window.fetch = async (url, options = {}) => {
        const method = options.method || 'GET';
        const body = options.body ? JSON.parse(options.body) : undefined;
        calls.push({ method, url, body });
        const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
        if (url === '/auth/me') return reply({ work_dir: state.work_dir, effective_work_dir: '/home/t/tasks', access_mode: state.mode, authenticator_bound: true, listen_host: '127.0.0.1' });
        if (url === '/auth/settings') { state.work_dir = body.work_dir; return reply({ ok: true }); }
        if (url === '/api/oss/config' && method === 'GET') return reply(ossView());
        if (url === '/api/oss/config' && method === 'PUT') { const { provider, accessKeySecret, ...fields } = body; state.oss.providers[provider] = { ...fields, hasAccessKeySecret: state.oss.providers[provider].hasAccessKeySecret || Boolean(accessKeySecret) }; return reply(ossView()); }
        if (url === '/api/oss/upload-provider' && method === 'PUT') { state.oss.uploadProvider = body.uploadProvider; return reply(ossView()); }
        if (url === '/api/oss/test' && method === 'POST') { if (state.ossTest === 404) return reply({ error: 'NOT_FOUND' }, 404); return reply(state.ossTest); }
        if (url === '/api/oss/test/finish' && method === 'POST') return reply({ ok: true });
        if (url.startsWith('/api/oss/config?provider=') && method === 'DELETE') { const provider = url.split('=')[1]; state.oss.providers[provider] = { region: '', bucket: '', accessKeyId: '', prefix: '', publicBaseUrl: '', hasAccessKeySecret: false }; if (state.oss.uploadProvider === provider) state.oss.uploadProvider = ''; return reply(ossView()); }
        if (url === '/api/translate/config' && method === 'GET') return reply({ provider: state.tr.provider, providers: state.tr.providers, instructions: state.tr.instructions || '', review_before_send: state.tr.review === true });
        if (url === '/api/translate/config' && method === 'PUT') { state.tr.provider = body.provider; Object.assign(state.tr.providers[body.provider], { baseUrl: body.baseUrl, model: body.model, }); if (body.instructions !== undefined) state.tr.instructions = body.instructions; if (body.review_before_send !== undefined) state.tr.review = body.review_before_send; return reply({ ok: true }); }
        if (url === '/api/translate/config' && method === 'DELETE') { state.tr = makeTr(); return reply({ ok: true }); }
        if (url === '/api/speech/config' && method === 'GET') return reply(state.vi);
        if (url === '/api/speech/config' && method === 'PUT') { Object.assign(state.vi, { region: body.region, language: body.language, model: body.model, endpoint: body.endpoint, hotwords: body.hotwords, vocabularyId: body.vocabularyId, noiseThreshold: body.noiseThreshold === '' ? null : Number(body.noiseThreshold), }); return reply(state.vi); }
        if (url === '/api/speech/config' && method === 'DELETE') { state.vi = makeVi(); return reply({ ok: true }); }
        if (url === '/api/remote-tokens' && method === 'GET') return reply(state.tokens || [{ id: 5, name: '<img src=x onerror="window.pwned=1">', token_prefix: 'tok_ab', scopes: 'engine' }]);
        if (url === '/api/remote-tokens/pairing') return reply({ code: 'ABCD-1234' });
        if (url === '/api/remote-tokens/5' && method === 'DELETE') { state.tokens = []; return reply({ ok: true }); }
        if (url === '/auth/logout') return reply({ ok: true });
        if (url === '/auth/mode') return reply(state.modeReply || { error: 'AUTH_CODE_INVALID' }, state.modeReply ? 200 : 400);
        if (url === '/api/remote-servers') return reply([]);
        // Devices and sign-ins (AccessLog.jsx, read when Account and security opens): one device, no events; scripts/test-h5-access-log-browser.cjs tests the part.
        if (url === '/api/access/devices') return reply({ mode: state.mode, can_sign_out: true, current_device: 'abcdef123456', alerts: { enabled: true }, ip_note: null, devices: [{ id: 'abcdef123456', name: 'Chrome on macOS', custom_name: null, first_seen: 1764000000000, last_seen: 1764000000000, last_ip: '192.168.1.5', ips_seen_count: 1, confirmed: true, revoked_at: null, current: true, sessions: 1, loopback: false }] });
        if (url.startsWith('/api/access/events')) return reply({ events: [], more: false });
        if (url === '/api/access/settings') return reply({ access_alerts: true });
        if (url === '/auth/passkeys') return reply({ passkeys: [], usable: true }); // Passkeys (Passkeys.jsx): scripts/test-h5-passkey-browser.cjs tests the part
        if (url === '/api/peer-fs/settings' || url === '/api/shared-rules' || url === '/api/oss/agent-access' || url === '/api/agent-skills' || url === '/api/agent-skills/wanted') return reply({ error: 'NOT_FOUND' }, 404); // an older server: those parts are not drawn
        throw new Error(`unexpected ${method} ${url}`);
      };
    });
    await addShell(page); // the shell draws the page, and the settings with it
    await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
    await page.locator('#h5-settings').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#h5-update-check, #h5-update-log, #h5-update-hint').count(), 0, 'the updater moved to the header Update button');
    // The header Update button reads the update state for its red dot when the page loads; that is not a settings read.
    const openGroup = id => openSettingsGroup(page, id);
    // T-Attention reads its list (and opens its live stream) when the page loads, for the badge of row 2, and its Updates once (attention-feed.mjs): not settings reads either. Nor is the
    // plan usage of the session header (GET /api/agent-usage, docs/design/plan-usage-page.md).
    // Linked services is read when the sheet opens: an older server answers 404 and the group is not drawn. So are the linked devices, the main engine and the settings
    // sync, which decide whether the tabs at the top are drawn (here: no linked device, no tabs).
    const calls = () => page.evaluate(() => window.calls.filter(call => !call.url.startsWith('/api/system/') && !call.url.startsWith('/api/service-links') && call.url !== '/api/device-settings/devices' && call.url !== '/api/settings-sync' && call.url !== '/api/main-engine' && !/^\/api\/attention(\/updates)?(\?|$)/.test(call.url) && !call.url.startsWith('/api/agent-usage') && !['/api/ui-events/settings', '/api/usage-time/settings'].includes(call.url) && call.url !== '/api/apps' && !call.url.startsWith('/api/usage-time/summary') && !/^\/api\/(plugin-market\/(status|installed)|attention\/(plugins|market))$/.test(call.url))); // the rows of the home's Apps section read the apps and their use, and the counts of "Apps and plugins" (catalogue-read.mjs); the first screen reads the two usage switches (usage-track.mjs, usage-time.mjs)
    assert.equal(await page.locator('#h5-settings-tabs').count(), 0, 'no tabs without a linked device');
    const GROUPS = ['New sessions', 'Translation and voice input', 'Touch, sound and vibration', 'Engines', 'Keys and storage', 'Account and security', 'Phone and Mac apps', 'Apps and plugins', 'Connection details', 'Environment', 'Usage recording', 'Changes by agent sessions', 'Version and updates']; // the group rows of the home, in the order of its sections (the page rows and the app rows are not groups)
    assert.deepEqual((await calls()).map(call => call.url), [], 'nothing is read until a group is opened');
    assert.deepEqual(await listedTitles(page), GROUPS);
    // The first page: the groups as one-line rows (a 44px touch target at least), then the foot with the language and Log out, Log out last.
    const rows = await page.evaluate(() => [...document.querySelectorAll('#h5-settings .h5-settings-group-item')].map(el => ({ id: el.id, height: Math.round(el.getBoundingClientRect().height), text: el.querySelector('.MuiListItemText-primary').textContent })));
    assert.deepEqual(rows.map(row => row.text), GROUPS);
    assert.ok(rows.every(row => row.height >= 44), `every row is a 44px touch target: ${JSON.stringify(rows)}`);
    assert.deepEqual(await page.locator('#h5-settings .h5-settings-foot button').evaluateAll(nodes => nodes.map(node => [node.id, Math.round(node.getBoundingClientRect().height) >= 44])), [['h5-lang', true], ['h5-logout', true]]);
    assert.equal(await page.locator('#h5-settings').getByText('Log out', { exact: true }).count(), 1, 'the Log out text is not repeated');
    assert.equal(await page.locator('#h5-settings-page').isVisible(), false, 'no group page is open yet');

    // Working directory: the effective default is shown; an unchanged default stays inherited, a new path is saved, clearing restores the default.
    // Its group "Info" reads its parts when it opens.
    await openGroup('info');
    assert.equal(await page.locator('#h5-sec-workdir .h5-setting-subheading').first().textContent(), 'Working directory');
    await page.waitForFunction(() => document.getElementById('h5-workdir').value === '/home/t/tasks');
    // Save is disabled until something in its card changed; typing the default back disables it again, so the default is never saved as a fixed path.
    assert.equal(await page.locator('#h5-workdir-save').isDisabled(), true, 'Save is disabled while nothing changed');
    await page.fill('#h5-workdir', '/data/tasks');
    assert.equal(await page.locator('#h5-workdir-save').isDisabled(), false, 'an edit enables Save');
    await page.fill('#h5-workdir', '/home/t/tasks');
    assert.equal(await page.locator('#h5-workdir-save').isDisabled(), true, 'the saved value typed back disables it again');
    assert.equal((await calls()).filter(call => call.url === '/auth/settings').length, 0, 'the untouched default is not saved as a fixed path');
    // Wait until a save is finished (it reads the settings again and refills the field) before typing, as a person would: typing earlier is overwritten by the refill.
    await page.fill('#h5-workdir', '/data/tasks');
    await page.click('#h5-workdir-save');
    await page.waitForFunction(() => state.work_dir === '/data/tasks' && !document.getElementById('h5-workdir-feedback').hidden);
    assert.equal(await page.locator('#h5-workdir-save').isDisabled(), true, 'Save is disabled again after saving');
    await page.fill('#h5-workdir', '');
    await page.click('#h5-workdir-save');
    await page.waitForFunction(() => calls.filter(call => call.url === '/auth/settings').length === 2 && !document.getElementById('h5-workdir-feedback').hidden);
    assert.equal(await page.inputValue('#h5-workdir'), '/home/t/tasks', 'clearing the path shows the default in effect');
    assert.equal(await page.evaluate(() => state.work_dir), null);

    // Image and file upload (Alibaba Cloud OSS, then Tencent Cloud COS: one group each): values are echoed, the secret is never shown, and an empty secret is sent so the server keeps the saved one.
    await openGroup('alibaba-cloud');
    await openRow(page, 'oss');
    await page.waitForFunction(() => document.getElementById('h5-oss-bucket').value === 'b1');
    assert.equal(await page.inputValue('#h5-oss-accessKeySecret'), '');
    assert.equal(await page.getAttribute('#h5-oss-accessKeySecret', 'placeholder'), 'Saved. Leave empty to keep it.');
    assert.equal(await page.locator('#h5-oss-secret-hint').count(), 0, 'a saved secret needs no line');
    // Two cards, one per storage service, each with a switch "Use for image and file upload" that takes effect at once (turning one on turns the other off).
    assert.deepEqual(await page.locator('#h5-sec-oss-title, #h5-sec-cos-title').allTextContents(), ['Tencent Cloud COS', 'Alibaba Cloud OSS']);
    assert.equal(await page.locator('#h5-oss-enabled-desc').textContent(), 'Only one storage service is used for uploads.');
    assert.equal(await page.isChecked('#h5-oss-enabled'), false);
    assert.equal(await page.isDisabled('#h5-cos-enabled'), true, 'a service without saved settings cannot be chosen');
    await page.fill('#h5-oss-bucket', 'b2');
    await page.click('#h5-oss-save');
    await page.waitForFunction(() => state.oss.providers.oss.bucket === 'b2');
    const put = (await calls()).find(call => call.method === 'PUT' && call.url === '/api/oss/config');
    assert.equal(put.body.provider, 'oss');
    assert.equal(Object.hasOwn(put.body, 'enabled'), false, 'Save does not change which service uploads');
    assert.equal(put.body.accessKeySecret, '');
    await page.locator('.h5-notice-action-button[data-action="Enable"]').waitFor(); // saved while nothing is used for upload: the notice offers the switch
    await page.locator('.h5-notice-action-button[data-action="Enable"]').click();
    await page.waitForFunction(() => state.oss.uploadProvider === 'oss' && document.getElementById('h5-oss-enabled').checked);
    assert.deepEqual((await calls()).filter(call => call.url === '/api/oss/upload-provider').map(call => call.body), [{ uploadProvider: 'oss' }]);
    // Test upload: the fields as typed go to the server (saved or not); the server names the failing step, and the page then sends one small form POST to
    // the bucket the way a real upload does, which is the CORS check. Each result has its own sentence under the card.
    const bucket = 'https://b2.oss-cn-hangzhou.aliyuncs.com/';
    const cors = { host: bucket, fields: { key: 'p/t-agent-test/x.txt', policy: 'pol' }, token: 'tok' };
    let bucketMode = 'ok';
    await page.route(bucket, route => {
      if (bucketMode === 'blocked') return route.abort();
      const headers = { 'Access-Control-Allow-Origin': '*' };
      if (bucketMode === 'refused') return route.fulfill({ status: 403, headers, contentType: 'application/xml', body: '<Error><Code>AccessDenied</Code><Message>You are denied by bucket referer policy.</Message></Error>' });
      return route.fulfill({ status: 200, headers, body: '' });
    });
    const testIt = async (answer, mode) => {
      await page.evaluate(({ answer }) => { window.state.ossTest = answer; window.calls.length = 0; }, { answer });
      bucketMode = mode;
      await page.fill('#h5-oss-bucket', 'b2'); // typed, not saved: the test uses the form
      await page.click('#h5-oss-test');
      await page.waitForFunction(() => document.getElementById('h5-oss-test-result').textContent.length > 0);
      return page.locator('#h5-oss-test-result').textContent();
    };
    assert.equal(await page.locator('#h5-oss-test').textContent(), 'Test upload');
    assert.equal(await testIt({ ok: true, cors }, 'ok'), 'Test file uploaded and read back. The bucket’s CORS rule allows this page.');
    const testCall = (await calls()).find(call => call.url === '/api/oss/test');
    assert.equal(testCall.body.bucket, 'b2', 'the fields as typed are sent');
    assert.equal(testCall.body.accessKeySecret, '', 'no saved secret is sent back');
    await page.waitForFunction(() => window.calls.some(call => call.url === '/api/oss/test/finish' && call.body.token === 'tok'));
    assert.match(await testIt({ ok: false, step: 'credentials' }, 'ok'), /^The AccessKey ID or secret was not accepted\./);
    assert.match(await testIt({ ok: false, step: 'bucket' }, 'ok'), /^The bucket was not found or did not answer\./);
    assert.match(await testIt({ ok: false, step: 'object' }, 'ok'), /^The key works, but writing, reading or deleting a test file failed\./);
    assert.equal(await testIt({ ok: true, cors }, 'blocked'), 'This page could not send the test file to the bucket. Add a CORS rule to the bucket that allows POST from http://app.test.');
    const refused = await testIt({ ok: true, cors }, 'refused');
    assert.match(refused, /refused the test file sent from this page · OSS rejected the upload \(AccessDenied\) · The bucket's hotlink protection does not allow uploads from http:\/\/app\.test\. In the OSS console, add http:\/\/app\.test to the Referer whitelist of the bucket, or allow an empty Referer · OSS said: “You are denied by bucket referer policy\.”$/, 'the test says why the bucket refused it');
    // Tencent Cloud COS has its own group and card (h5-cos-*): its own labels and hint, its own fields, and nothing of the OSS card is carried into it.
    await openGroup('tencent-cloud');
    await openRow(page, 'cos');
    assert.equal(await page.inputValue('#h5-cos-bucket'), '', 'the OSS bucket is not carried to COS');
    assert.equal(await page.inputValue('#h5-cos-prefix'), '');
    assert.equal(await page.locator('label[for="h5-cos-accessKeyId"]').textContent(), 'SecretId');
    assert.equal(await page.locator('label[for="h5-cos-accessKeySecret"]').textContent(), 'SecretKey');
    assert.equal(await page.locator('label[for="h5-cos-region"]').textContent(), 'Region');
    assert.equal(await page.locator('#h5-cos-secret-hint').textContent(), 'The secret is required for first-time setup.', 'the OSS secret is not offered for COS');
    assert.match(await page.locator('#h5-cos-hint').textContent(), /straight to COS/);
    assert.doesNotMatch(await page.locator('#h5-oss-hint').textContent(), /straight to COS/);
    await page.fill('#h5-cos-region', 'ap-guangzhou');
    await page.fill('#h5-cos-bucket', 'images-1250000000');
    await page.fill('#h5-cos-accessKeyId', 'AKIDx');
    await page.fill('#h5-cos-accessKeySecret', 'keyy');
    await page.evaluate(() => { window.state.ossTest = { ok: false, step: 'credentials' }; window.calls.length = 0; });
    await page.click('#h5-cos-test');
    await page.waitForFunction(() => document.getElementById('h5-cos-test-result').textContent.length > 0);
    assert.match(await page.locator('#h5-cos-test-result').textContent(), /^The SecretId or SecretKey was not accepted\./);
    const cosTest = (await calls()).find(call => call.url === '/api/oss/test');
    assert.equal(cosTest.body.provider, 'cos');
    assert.equal(cosTest.body.bucket, 'images-1250000000');
    assert.match(await page.locator('#h5-oss-test-result').textContent(), /refused the test file/, 'each card keeps its own test result');
    assert.equal(await page.isDisabled('#h5-cos-enabled'), true, 'not saved yet: it cannot be chosen');
    await page.click('#h5-cos-save');
    await page.waitForFunction(() => state.oss.providers.cos.bucket === 'images-1250000000');
    // The server state changes before the page re-renders the card, so wait for the hint itself.
    await page.waitForFunction(() => document.getElementById('h5-cos-accessKeySecret')?.getAttribute('placeholder') === 'Saved. Leave empty to keep it.');
    assert.equal(await page.inputValue('#h5-oss-bucket'), 'b2', 'the OSS card keeps its fields');
    assert.equal(await page.locator('#h5-cos-secret-hint').count(), 0);
    assert.equal(await page.isChecked('#h5-oss-enabled'), true, 'saving COS does not change which service uploads');
    await page.click('#h5-cos-enabled');
    await page.waitForFunction(() => state.oss.uploadProvider === 'cos' && document.getElementById('h5-cos-enabled').checked && !document.getElementById('h5-oss-enabled').checked);
    await openGroup('alibaba-cloud');
    await openRow(page, 'oss');
    await page.click('#h5-oss-enabled');
    await page.waitForFunction(() => state.oss.uploadProvider === 'oss' && !document.getElementById('h5-cos-enabled').checked, null, { timeout: 5000 });
    // An older server has no route: the button goes away.
    await page.evaluate(() => { window.state.ossTest = 404; });
    await page.click('#h5-oss-test');
    await page.waitForFunction(() => !document.getElementById('h5-oss-test'));

    // Both off means upload is off. A Save while nothing is used for upload says so with a notice whose Enable action turns the saved service on.
    await page.click('#h5-oss-enabled');
    await page.waitForFunction(() => state.oss.uploadProvider === '' && !document.getElementById('h5-oss-enabled').checked);
    await page.fill('#h5-oss-bucket', 'b3');
    await page.click('#h5-oss-save');
    await page.waitForFunction(() => state.oss.providers.oss.bucket === 'b3' && state.oss.uploadProvider === '');
    await page.locator('.h5-notice-action-button[data-action="Enable"]').waitFor();
    assert.match(await page.locator('.h5-notice, [role="status"], [role="alert"]').filter({ hasText: 'upload is not enabled' }).first().textContent(), /Turn on “Use for image and file upload”/);
    await page.locator('.h5-notice-action-button[data-action="Enable"]').click();
    await page.waitForFunction(() => state.oss.uploadProvider === 'oss');
    await page.waitForFunction(() => document.getElementById('h5-oss-enabled').checked);

    await page.click('#h5-oss-clear');
    const ossAsked = await answerConfirm(page, false, { touch: true });
    assert.match(ossAsked, /Delete the upload settings\?/);
    assert.match(ossAsked, /The bucket and its keys are removed from this device\./);
    assert.equal(await page.evaluate(() => window.state.oss.providers.oss.hasAccessKeySecret), true, 'Cancel deletes nothing');
    await page.click('#h5-oss-clear');
    await answerConfirm(page, true, { touch: true });
    await page.waitForFunction(() => state.oss.providers.oss.hasAccessKeySecret === false && document.getElementById('h5-oss-bucket').value === '');
    assert.equal(await page.evaluate(() => state.oss.providers.cos.bucket), 'images-1250000000', 'deleting one service keeps the other');
    assert.equal(await page.inputValue('#h5-cos-bucket'), 'images-1250000000');
    assert.equal(await page.evaluate(() => state.oss.uploadProvider), '', 'the upload service was deleted: upload is off');

    // Translation (the first card of its group, before voice input): one key per provider; unsaved input survives switching providers; the saved key is never shown.
    await openGroup('translation');
    assert.deepEqual(await page.locator('#h5-set-translation .h5-setting-subheading').allTextContents(), ['Translation', 'Voice input']);
    await page.waitForFunction(() => document.getElementById('h5-tr-model').value === 'deepseek-chat');
    assert.deepEqual(await page.locator('#h5-tr-provider option').allTextContents(), ['DeepSeek (Key saved)', 'GLM']);
    // One key per provider: no key field; the line says where the key comes from and opens that group.
    assert.equal(await page.locator('#h5-sec-translate input[type="password"]').count(), 0, 'no API key field');
    assert.equal(await page.locator('#h5-tr-key').textContent(), 'Key from DeepSeek settings');
    await openRow(page, 'translate');
    await page.fill('#h5-tr-model', 'deepseek-reasoner');
    await page.selectOption('#h5-tr-provider', 'glm');
    assert.equal(await page.inputValue('#h5-tr-model'), 'glm-4');
    assert.equal(await page.locator('#h5-tr-key').textContent(), 'No GLM key yet. Add it in GLM settings.');
    await page.selectOption('#h5-tr-provider', 'deepseek');
    assert.equal(await page.inputValue('#h5-tr-model'), 'deepseek-reasoner', 'input that is not saved yet is kept');
    await page.selectOption('#h5-tr-provider', 'glm');
    await page.evaluate(() => { window.opened = []; const real = window.H5UI.actions.openSettings; window.H5UI.actions.openSettings = id => { window.opened.push(id); }; window.restoreOpen = () => { window.H5UI.actions.openSettings = real; }; });
    await page.click('#h5-tr-key-open');
    assert.deepEqual(await page.evaluate(() => window.opened), ['glm'], 'the link opens the group of the provider');
    await page.evaluate(() => window.restoreOpen());
    await page.click('#h5-tr-save');
    await page.waitForFunction(() => state.tr.provider === 'glm');
    // The save ends with a reload of the card that puts the stored values back into its fields: wait for it before typing, or it wipes the typing.
    await page.waitForFunction(() => /Translation settings saved/.test(document.getElementById('h5-tr-feedback')?.textContent || ''));
    const trPut = (await calls()).find(call => call.method === 'PUT' && call.url === '/api/translate/config');
    assert.deepEqual(trPut.body, { provider: 'glm', baseUrl: 'https://glm.example/v4', model: 'glm-4' }, 'no key is sent');
    assert.equal(await page.locator('#h5-tr-provider').inputValue(), 'glm', 'the provider in use is selected after saving');
    // The glossary and the review switch: empty and off at first, saved with the card's Save (only what changed is sent), echoed after the reload.
    assert.equal(await page.inputValue('#h5-tr-instructions'), '', 'no glossary yet');
    assert.equal(await page.locator('#h5-tr-review').isChecked(), false, 'review before sending is off by default');
    assert.equal(await page.locator('#h5-tr-save').isDisabled(), true, 'nothing to save');
    await page.fill('#h5-tr-instructions', 'floating window = X\nsession = Y');
    await page.locator('#h5-tr-review-row').click();
    assert.equal(await page.locator('#h5-tr-save').isDisabled(), false, 'the edits can be saved');
    await page.click('#h5-tr-save');
    await page.waitForFunction(() => state.tr.review === true && state.tr.instructions === 'floating window = X\nsession = Y');
    await page.waitForFunction(() => /Translation settings saved/.test(document.getElementById('h5-tr-feedback')?.textContent || '')); // the reload after the save is done (an edit clears the message)
    const extraPut = (await calls()).filter(call => call.method === 'PUT' && call.url === '/api/translate/config').at(-1);
    assert.deepEqual(extraPut.body, { provider: 'glm', baseUrl: 'https://glm.example/v4', model: 'glm-4', instructions: 'floating window = X\nsession = Y', review_before_send: true });
    assert.equal(await page.inputValue('#h5-tr-instructions'), 'floating window = X\nsession = Y', 'the stored glossary is echoed');
    assert.equal(await page.locator('#h5-tr-review').isChecked(), true, 'and the stored switch');
    assert.equal(await page.locator('#h5-tr-save').isDisabled(), true, 'saved: nothing to save');
    await page.click('#h5-tr-clear');
    assert.match(await answerConfirm(page, true, { touch: true }), /Delete the translation settings\?/);
    await page.waitForFunction(() => state.tr.provider === 'deepseek');

    // Voice input: the key is never echoed, the address in use follows the region and a custom endpoint, an empty noise filter is the service default.
    await page.waitForFunction(() => document.getElementById('h5-vi-model').value === 'asr-1');
    assert.equal(await page.locator('#h5-sec-voice input[type="password"]').count(), 0, 'no API key field');
    assert.equal(await page.locator('#h5-vi-key').textContent(), 'No key yet. Add it in Alibaba Cloud › Bailian.');
    assert.equal(await page.locator('#h5-vi-effective').textContent(), 'Address in use: wss://cn.example/ws');
    await openRow(page, 'voice');
    await page.selectOption('#h5-vi-region', 'intl');
    assert.equal(await page.locator('#h5-vi-effective').textContent(), 'Address in use: wss://intl.example/ws');
    await page.fill('#h5-vi-url', 'wss://mine.example/ws');
    assert.equal(await page.locator('#h5-vi-effective').textContent(), 'Address in use: wss://mine.example/ws');
    await page.fill('#h5-vi-noise', '0.3');
    await page.fill('#h5-vi-hotwords', 'Claude\nT-Agent');
    await page.selectOption('#h5-vi-language', 'en');
    // The Bailian key is in the provider's place (Alibaba Cloud > Bailian): once the answer says so, the line says where it comes from.
    await page.evaluate(() => { state.vi.has_key = true; state.vi.key_from = 'bailian'; state.vi.keySource = 'saved'; });
    await page.click('#h5-vi-save');
    await page.waitForFunction(() => window.calls.some(call => call.method === 'PUT' && call.url === '/api/speech/config'));
    const viPut = (await calls()).find(call => call.method === 'PUT' && call.url === '/api/speech/config');
    assert.deepEqual(viPut.body, { provider: 'bailian', region: 'intl', language: 'en', model: 'asr-1', endpoint: 'wss://mine.example/ws', noiseThreshold: '0.3', hotwords: 'Claude\nT-Agent', vocabularyId: '' });
    await page.waitForFunction(() => document.getElementById('h5-vi-key').textContent === 'Key from Alibaba Cloud › Bailian');
    // With only the server's environment key the line says so (key_from is null).
    await page.evaluate(() => { state.vi.has_key = true; state.vi.key_from = null; state.vi.keySource = 'environment'; });
    await page.fill('#h5-vi-model', 'asr-1');
    await page.fill('#h5-vi-model', 'asr-2');
    await page.click('#h5-vi-save');
    await page.waitForFunction(() => document.getElementById('h5-vi-key').textContent.startsWith('Using DASHSCOPE_API_KEY'));
    assert.equal(await page.inputValue('#h5-vi-noise'), '0.3');
    // Delete the voice settings: its own question (title, what is removed and from where); Cancel keeps them, Delete removes them.
    await page.click('#h5-vi-clear');
    const viAsked = await answerConfirm(page, false, { touch: true });
    assert.match(viAsked, /Delete the voice settings\?/);
    assert.match(viAsked, /The key and the region are removed from this device\./);
    assert.equal(await page.evaluate(() => window.state.vi.region), 'intl', 'Cancel deletes nothing');
    await page.click('#h5-vi-clear');
    const box = page.locator('#h5-confirm');
    await box.waitFor({ state: 'visible' });
    assert.equal(await box.locator('#h5-confirm-accept').evaluate(node => getComputedStyle(node).color !== getComputedStyle(document.querySelector('#h5-confirm-cancel')).color), true, 'the confirming button is in the error colour');
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'h5-confirm-cancel', 'a destructive question starts on Cancel');
    await page.keyboard.press('Escape');
    await box.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.state.vi.region), 'intl', 'Escape cancels');
    await page.click('#h5-vi-clear');
    await answerConfirm(page, true, { touch: true });
    await page.waitForFunction(() => state.vi.region === 'cn' && document.getElementById('h5-vi-region').value === 'cn' && document.getElementById('h5-vi-noise').value === '');

    // Unsaved edits survive leaving a group and coming back (a card with edits is not read again); a card without edits is read again; "Saved" goes at the next edit.
    await openRow(page, 'voice');
    await page.fill('#h5-vi-model', 'asr-edited');
    await openRow(page, 'translate');
    await page.fill('#h5-tr-model', 'draft-model');
    await openGroup('connection-details');
    await openGroup('translation');
    assert.equal(await page.inputValue('#h5-vi-model'), 'asr-edited', 'voice edit kept');
    assert.equal(await page.inputValue('#h5-tr-model'), 'draft-model', 'translation edit kept');
    await openRow(page, 'voice');
    await page.fill('#h5-vi-model', 'asr-1');
    await page.evaluate(() => { state.vi.model = 'asr-9'; });
    await openGroup('connection-details');
    await openGroup('translation');
    await page.waitForFunction(() => document.getElementById('h5-vi-model').value === 'asr-9');
    assert.equal(await page.inputValue('#h5-tr-model'), 'draft-model', 'the other card is still edited');
    await openRow(page, 'voice');
    await page.fill('#h5-vi-model', 'asr-save');
    await page.click('#h5-vi-save');
    await page.waitForFunction(() => !document.getElementById('h5-vi-feedback').hidden);
    await page.fill('#h5-vi-model', 'asr-10');
    assert.equal(await page.locator('#h5-vi-feedback').isHidden(), true, 'the Saved line goes at the next edit');
    await openGroup('info');
    await page.fill('#h5-workdir', '/tmp/draft-dir');
    await openGroup('alibaba-cloud');
    await openRow(page, 'oss');
    await page.fill('#h5-oss-bucket', 'draft-bucket');
    await openGroup('connection-details');
    await openGroup('info');
    assert.equal(await page.inputValue('#h5-workdir'), '/tmp/draft-dir', 'working directory edit kept');
    await openGroup('alibaba-cloud');
    await openRow(page, 'oss');
    assert.equal(await page.inputValue('#h5-oss-bucket'), 'draft-bucket', 'upload edit kept');
    await openGroup('info');
    await page.fill('#h5-workdir', '/home/t/tasks');
    await openGroup('connection-details');
    await openGroup('info');
    assert.equal(await page.locator('#h5-workdir-save').isDisabled(), true, 'an unmodified default cannot be saved as a fixed path');
    await page.fill('#h5-workdir', '/y');
    await page.click('#h5-workdir-save');
    await page.waitForFunction(() => !document.getElementById('h5-workdir-feedback').hidden);
    await page.fill('#h5-workdir', '/x');
    assert.equal(await page.locator('#h5-workdir-feedback').isHidden(), true, 'Saved goes at the next edit (working directory)');
    await page.fill('#h5-workdir', '');
    await openGroup('alibaba-cloud');
    await openRow(page, 'oss');
    await page.fill('#h5-oss-bucket', 'b1');

    // Leaving with edits asks first: closing the page with several cards edited, then with one; Keep editing stays, Discard closes and drops the edits.
    await page.evaluate(() => {
      let seq = 0;
      window.H5UI.actions.openSettings = group => window.H5UI.set({ settingsOpen: true, settingsTarget: typeof group === 'string' && group ? { id: group, seq: ++seq } : null });
      window.H5UI.actions.closeSettings = () => window.H5UI.set({ settingsOpen: false, settingsTarget: null });
    });
    await openGroup('translation');
    await openRow(page, 'voice');
    await page.fill('#h5-vi-model', 'asr-edit-again');
    await backToList(page);
    await page.locator('#h5-close-settings').tap();
    const severalAsked = await answerConfirm(page, false, { touch: true });
    assert.match(severalAsked, /Discard changes\?/);
    assert.match(severalAsked, /\d+ settings cards have edits that are not saved\./);
    assert.equal(await page.locator('#h5-settings').isVisible(), true, 'Keep editing leaves the page open');
    await page.locator('#h5-close-settings').tap();
    await page.locator('#h5-confirm').waitFor({ state: 'visible' });
    assert.deepEqual(await page.locator('#h5-confirm .MuiDialogActions-root button').allTextContents(), ['Keep editing', 'Discard'], 'the dismissive button first');
    await page.locator('#h5-confirm-accept').tap();
    await page.locator('#h5-settings').waitFor({ state: 'hidden' });
    const ossReads = () => page.evaluate(() => window.calls.filter(call => call.url === '/api/oss/config' && call.method === 'GET').length);
    const readsBefore = await ossReads();
    await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
    await page.locator('#h5-settings').waitFor({ state: 'visible' });
    await openGroup('alibaba-cloud');
    await openRow(page, 'oss');
    await page.waitForFunction(before => window.calls.filter(call => call.url === '/api/oss/config' && call.method === 'GET').length > before, readsBefore); // read again: the discarded edit is gone
    await page.waitForTimeout(150);
    await page.fill('#h5-oss-bucket', 'edited-bucket');
    await backToList(page);
    await page.locator('#h5-close-settings').tap();
    assert.match(await answerConfirm(page, false, { touch: true }), /Alibaba Cloud OSS has edits that are not saved\./);
    await page.locator('#h5-close-settings').tap();
    await answerConfirm(page, true, { touch: true });
    await page.locator('#h5-settings').waitFor({ state: 'hidden' });
    await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
    await page.locator('#h5-settings').waitFor({ state: 'visible' });
    // Without edits it closes at once, with no question.
    await page.locator('#h5-close-settings').tap();
    await page.locator('#h5-settings').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#h5-confirm').isVisible(), false, 'no question without edits');
    await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
    await page.locator('#h5-settings').waitFor({ state: 'visible' });

    // Find a setting: the field is always above the group list; a result names its place and opens the part; Escape (or the clear button) brings the groups back.
    await backToList(page);
    const search = page.locator('#h5-settings-search');
    await search.waitFor({ state: 'visible' });
    await search.fill('pass');
    await page.locator('#h5-settings-result-passkeys').waitFor();
    assert.equal(await page.locator('#h5-settings-groups').count(), 0, 'the results replace the group list');
    assert.equal(await page.locator('#h5-settings-result-passkeys mark').innerText(), 'Pass', 'the match is marked');
    assert.equal(await page.locator('#h5-settings-result-passkeys').innerText(), 'Passkeys \u00b7 Account and security', 'no tab name without tabs');
    await search.fill('2FA');
    await page.locator('#h5-settings-result-authenticator').waitFor();
    await search.fill('bucket');
    await page.locator('#h5-settings-result-oss').waitFor();
    await search.fill('zzzz');
    assert.equal(await page.locator('#h5-settings-no-result').innerText(), 'No setting matches');
    await search.press('Escape');
    assert.equal(await search.inputValue(), '', 'Escape empties the field');
    await page.locator('#h5-settings-groups').waitFor();
    assert.equal(await page.locator('#h5-settings').isVisible(), true, 'Escape in the field does not close the page');
    await search.fill('access mode');
    await page.locator('#h5-settings-result-access').tap();
    await page.waitForFunction(() => { const node = document.getElementById('h5-set-account-security'); return node && !node.hidden; });
    assert.equal(await page.locator('#h5-settings-search').inputValue(), '', 'a choice empties the field');
    await backToList(page);
    await search.fill('x');
    await page.locator('#h5-settings-search-clear').tap();
    assert.equal(await search.inputValue(), '', 'the clear button empties the field');

    // Let other clients connect to this one (Connection → Advanced, folded at first; until the sheet was tidied up the group "Remote service"): tokens are
    // drawn as text, a pairing code can be made, a token can be revoked. The list is read only when "Advanced" unfolds.
    await openGroup('connection-details');
    assert.equal(await page.getAttribute('#h5-devices-advanced-toggle', 'aria-expanded'), 'false');
    assert.equal(await page.locator('#h5-token-create').isVisible(), false, 'the one-way options are folded away');
    assert.equal((await calls()).filter(call => call.url === '/api/remote-tokens').length, 0, 'nothing of Advanced is read while it is folded');
    await page.locator('#h5-devices-advanced-toggle').tap();
    await page.waitForSelector('.h5-token-row');
    assert.equal(await page.locator('#h5-remote-origin').textContent(), 'http://app.test');
    assert.equal(await page.locator('.h5-token-row img').count(), 0);
    assert.equal(await page.evaluate(() => window.pwned), undefined);
    await page.click('#h5-token-create');
    await page.waitForSelector('#h5-token-created:not([hidden])');
    assert.equal(await page.locator('#h5-token-code').textContent(), 'ABCD-1234');
    await page.locator('.h5-token-row button').tap();
    assert.match(await answerConfirm(page, true, { touch: true }), /Revoke this pairing\?/);
    await page.waitForFunction(() => !document.querySelector('.h5-token-row'));
    assert.equal(await page.locator('#h5-token-list').textContent(), 'No tokens created yet');

    // Sign-in (in "Account and security"): external access is on; "Change…" asks first, and a refused code is explained.
    await openGroup('account-security');
    assert.deepEqual(await page.locator('#h5-set-account-security .h5-setting-subheading').allTextContents(), ['Alerts and requests', 'Sign-in', 'Passkeys', 'Devices and sign-ins', 'Recent events', 'Command line tokens']);
    await page.waitForFunction(() => !document.getElementById('h5-access-switch').disabled);
    assert.match(await page.locator('#h5-access-hint').textContent(), /^Authenticator and external access: a login is required/);
    assert.match(await page.locator('#h5-access-listen').textContent(), /listens only on 127\.0\.0\.1/);
    assert.equal(await page.locator('#h5-access-code').count(), 0, 'no code field in the page');
    await page.click('#h5-access-switch');
    const modeAsked = await answerConfirm(page, false, { touch: true });
    assert.match(modeAsked, /Switch to local access only\?/);
    assert.match(modeAsked, /Sessions on other devices end immediately\./);
    assert.equal((await calls()).filter(call => call.url === '/auth/mode').length, 0, 'declining the question changes nothing');
    await page.click('#h5-access-switch');
    await answerConfirm(page, true, { touch: true });
    await page.waitForFunction(() => !document.getElementById('h5-access-feedback').hidden);
    assert.equal(await page.locator('#h5-access-feedback').textContent(), 'The code is invalid or already used. Wait for the next code.');
    assert.deepEqual((await calls()).find(call => call.url === '/auth/mode').body, { mode: 'local' });
    // Local access only: "Change…" opens the dialog; its code field takes a pasted "123 456" and keeps only digits.
    await page.evaluate(() => { state.mode = 'local'; });
    await openGroup('connection-details');
    await openGroup('account-security');
    await page.waitForFunction(() => /^Local access only:/.test(document.getElementById('h5-access-hint').textContent));
    await page.click('#h5-access-switch');
    await page.locator('#h5-access-code').waitFor();
    await page.fill('#h5-access-code', '12 34-56 78');
    assert.equal(await page.inputValue('#h5-access-code'), '123456');
    await page.fill('#h5-access-code', '');
    await page.keyboard.insertText('987 654');
    assert.equal(await page.inputValue('#h5-access-code'), '987654', 'a pasted or autofilled spaced code is not cut');
    await page.locator('#h5-access-mode-cancel').tap();
    await page.locator('#h5-access-mode').waitFor({ state: 'detached' });
    await page.evaluate(() => { state.mode = 'remote'; });
    assert.equal(await page.locator('#h5-authenticator-replace').getAttribute('href'), '/auth/setup?return_to=/', 'opened at /, the page comes back to /');

    // Nothing is wider than the phone.
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow');
    assert.deepEqual(errors, []);
    console.log('h5 settings groups: ok');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
