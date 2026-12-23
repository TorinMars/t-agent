// Browser test of the recognition engine of the voice input on the real shell (VoiceSettings.jsx, voice-input.js), with Chromium's fake microphone and a fake
// Tencent Cloud: the settings form shows only the chosen engine's fields, saves them and tests them; the microphone of the box connects with the signed
// address, writes the partial and final text, sends the end on the second click and waits for the last result; a service error is told.
const { chromium } = require('playwright');
const { addShell } = require('./h5-shell-test-script.cjs');
const { openGroup } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://localhost:4599'; // localhost: getUserMedia needs a secure page
const read = file => fs.readFileSync(path.join(root, 'public', file), 'utf8');
const html = read('h5.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, '');
const SIGNED = 'wss://asr.cloud.tencent.com/asr/v2/1250000000?signature=s';

function installFakes(signed) {
  window.speech = []; window.saved = []; window.tests = 0;
  window.WebSocket = class {
    constructor(url) { this.url = url; this.sent = []; window.speech.push(this); setTimeout(() => { this.onopen?.(); this.emit({ code: window.code || 0, message: 'first' }); }, 0); }
    send(data) { this.sent.push(typeof data === 'string' ? data : data.byteLength); }
    emit(message) { this.onmessage?.({ data: JSON.stringify(message) }); }
    close() {}
  };
  const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  const config = {
    provider: 'bailian', providers: { bailian: 'Alibaba Cloud Bailian', tencent: 'Tencent Cloud' }, keySource: 'saved', has_key: true, key_from: 'bailian',
    region: 'beijing', regions: { beijing: { label: 'China (Beijing)', endpoint: 'wss://cn.example/ws' } }, language: 'zh', languages: { zh: 'Chinese' },
    model: 'fun-asr-realtime', tencentModel: '', effectiveTencentModel: '16k_zh_en', tencentAppId: '', effectiveTencentAppId: '1250000000',
  };
  window.fetch = async (url, options = {}) => {
    if (url === '/api/speech/token') return reply({ provider: 'tencent', url: signed, model: '16k_zh_en' });
    if (url === '/api/speech/config' && options.method === 'PUT') {
      const body = JSON.parse(options.body);
      window.saved.push(body);
      Object.assign(config, body, body.provider === 'tencent' ? { key_from: 'cos' } : {});
      return reply(config);
    }
    if (url === '/api/speech/config') return reply(config);
    if (url === '/api/speech/test') { window.tests += 1; return window.tests === 1 ? reply({ ok: true }) : reply({ error: 'Tencent Cloud refused the key: check the SecretId, SecretKey and App ID' }, 502); }
    return reply({ error: 'not mocked' }, 404);
  };
}

async function run(browser, { label, viewport, touch }) {
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}) });
  await context.grantPermissions(['microphone'], { origin: ORIGIN });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route(`${ORIGIN}/**`, route => (new URL(route.request().url()).pathname === '/' ? route.fulfill({ contentType: 'text/html', body: html }) : route.fulfill({ status: 404, body: '' })));
  await page.addInitScript(installFakes, SIGNED);
  await page.goto(`${ORIGIN}/`);
  await page.addStyleTag({ content: read('css/h5.css') });
  await addShell(page);
  await page.addScriptTag({ content: read('js/voice-overlay.js') });
  await page.addScriptTag({ content: read('js/voice-input.js') });

  // ── The settings form ──
  await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await openGroup(page, 'translation');
  const count = id => page.locator(id).count();
  await page.locator('#h5-vi-region').waitFor();
  assert.deepEqual([await count('#h5-vi-url'), await count('#h5-vi-tencent-model')], [1, 0], `${label}: the Alibaba fields`);
  await page.selectOption('#h5-vi-provider', 'tencent');
  assert.deepEqual([await count('#h5-vi-region'), await count('#h5-vi-url'), await count('#h5-vi-model'), await count('#h5-vi-tencent-model')], [0, 0, 0, 1], `${label}: only the Tencent fields`);
  assert.match(await page.locator('#h5-vi-key').innerText(), /Tencent Cloud key of Keys and storage/);
  assert.equal(await page.locator('#h5-vi-tencent-appid').getAttribute('placeholder'), '1250000000', `${label}: the App ID in effect`);
  assert.equal(await page.locator('#h5-vi-tencent-model').getAttribute('placeholder'), '16k_zh_en');
  assert.equal(await page.locator('#h5-vi-test').isDisabled(), true, `${label}: unsaved edits are saved first`);
  await page.locator('#h5-vi-save').click();
  await page.waitForFunction(() => window.saved.length === 1);
  const sent = await page.evaluate(() => window.saved[0]);
  assert.deepEqual([sent.provider, sent.tencentModel, sent.tencentAppId, 'region' in sent, 'model' in sent], ['tencent', '', '', false, false], `${label}: defaults are not saved as values`);
  await page.locator('#h5-vi-test').click();
  await page.locator('#h5-vi-test-result:visible').filter({ hasText: 'Works' }).waitFor();
  await page.locator('#h5-vi-test').click();
  await page.locator('#h5-vi-test-result:visible').filter({ hasText: 'refused the key' }).waitFor();
  const fits = await page.evaluate(() => ['h5-vi-provider', 'h5-vi-test', 'h5-vi-save'].every(id => { const box = document.getElementById(id).getBoundingClientRect(); return box.right <= window.innerWidth + 0.5; }));
  assert.ok(fits, `${label}: nothing runs off the side`);
  await page.evaluate(() => window.H5UI.set({ settingsOpen: false }));
  await page.locator('#h5-settings').waitFor({ state: 'detached' });

  // ── Recording: the signed address, frames, partial and final text, the end, the last result ──
  await page.evaluate(() => {
    const button = document.getElementById('h5-voice');
    window.voiceController = button.voiceInput;
    void window.voiceController.start();
  });
  await page.waitForFunction(() => window.speech.length === 1 && window.speech[0].sent.length >= 2, null, { timeout: 8000 });
  assert.equal(await page.evaluate(() => window.speech[0].url), SIGNED);
  const say = (text, slice, index, final) => page.evaluate(message => window.speech.at(-1).emit(message), { code: 0, result: { voice_text_str: text, slice_type: slice, index }, ...(final ? { final: 1 } : {}) });
  const box = () => page.locator('#h5-translate-input').inputValue();
  await say('Hello', 1, 0);
  assert.equal(await box(), 'Hello');
  await say('Hello.', 2, 0);
  await say('More', 0, 1);
  assert.equal(await box(), 'Hello. More');
  await page.evaluate(() => window.voiceController.stop());
  await page.waitForFunction(() => window.speech[0].sent.at(-1) === '{"type":"end"}', null, { timeout: 8000 });
  assert.equal(await page.evaluate(() => window.voiceController.state), 'stopping', `${label}: waits for the last result`);
  await say('More words.', 2, 1, true);
  await page.waitForFunction(() => window.voiceController.state === 'idle');
  assert.equal(await box(), 'Hello. More words.');

  // ── A refusal of the service is told ──
  await page.evaluate(() => { window.code = 4004; void window.voiceController.start(); });
  await page.getByText('quota left or is overdue').first().waitFor({ timeout: 8000 });
  await page.waitForFunction(() => window.voiceController.state === 'idle');

  assert.deepEqual(errors, [], `${label}: no page errors`);
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'], ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await run(browser, { label: 'phone 390', viewport: { width: 390, height: 844 }, touch: true });
    await run(browser, { label: 'computer', viewport: { width: 1280, height: 800 }, touch: false });
    console.log('Voice engine: the form of Tencent Cloud, save and test, recording with partial and final text, the end frame, a service error.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
