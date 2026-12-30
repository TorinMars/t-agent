// "Translation and voice input" of Settings as rows that open their form ("Settings rows" in docs/design/settings-rows.md), in real Chromium with every
// route mocked (the keys below are made up), at computer size (1440x900, a mouse) and phone size (390x844, touch), in English and Chinese:
// - both form rows are closed at first and say what is set up (a set-up service, one without a key, nothing chosen);
// - a press on a line, Enter and Space open it; opening the second closes the first, whose typed text stays; the closed row then says "Not saved";
// - openSettings('translate') and openSettings('voice') open their rows; Save, Delete all settings and Test send their requests; the voice switch acts at once;
// - two fields beside each other on the computer and one a row on the phone; the page's height with every row closed and with each form open, 44px
//   touch targets on the phone, no sideways scroll.
// SCREENSHOTS=<dir> saves the pictures.
const { chromium } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { settled } = require('./browser-test-wait.cjs');

const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-settings-translation-'));
process.env.T_AGENT_DATA_DIR = TEMP;

const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.SCREENSHOTS || '';
const SHORT = { timeout: 5000 };

// `variant`: 'set' (a service with a key, a recognition engine with one), 'nokey', 'none' (nothing chosen).
async function openPage(browser, wide, zh, variant = 'set') {
  const viewport = wide ? { width: 1440, height: 900 } : { width: 390, height: 844 };
  const context = await browser.newContext({ viewport, ...(wide ? {} : { isMobile: true, hasTouch: true }), ...(SHOTS ? { deviceScaleFactor: wide ? 1 : 2 } : {}) });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(language => {
    if (language) localStorage.setItem('ta-lang', language);
    // voice-input.js is not loaded here: a small stand-in with the switches and one start delay.
    const listeners = { enabled: new Set(), stay: new Set(), keep: new Set() };
    const voice = { enabled: true, stayReady: true, keepWarm: false, timings: [{ at: 0, kind: 'cold', mic: 120, sent: 200, ready: 300, results: 1, peak: 0.4 }] };
    const watch = key => listener => { listeners[key].add(listener); return () => listeners[key].delete(listener); };
    const set = (key, field) => value => { voice[field] = value; for (const listener of listeners[key]) listener(value); };
    window.voiceCalls = [];
    window.VoiceInput = {
      get enabled() { return voice.enabled; }, get stayReady() { return voice.stayReady; }, get keepWarm() { return voice.keepWarm; }, get timings() { return voice.timings; },
      setEnabled: value => { window.voiceCalls.push(['enabled', value]); set('enabled', 'enabled')(value); }, setStayReady: set('stay', 'stayReady'), setKeepWarm: set('keep', 'keepWarm'), canKeepWarm: () => true,
      onEnabled: watch('enabled'), onStayReady: watch('stay'), onKeepWarm: watch('keep'), onTimings: () => () => {},
    };
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
  }, zh ? 'zh' : '');
  const calls = [];
  const translate = {
    provider: variant === 'none' ? '' : 'deepseek', instructions: 'Keep code and file names as they are.', review_before_send: true,
    providers: {
      deepseek: { label: 'DeepSeek', has_key: variant === 'set', hasApiKey: variant === 'set', baseUrl: 'https://api.deepseek.example', model: 'deepseek-chat' },
      glm: { label: 'GLM', has_key: false, hasApiKey: false, baseUrl: 'https://glm.example/v4', model: 'glm-4' },
    },
  };
  if (variant === 'sends') Object.assign(translate, { enabled: true, hasApiKey: true, typed_send: 'typed', voice_release: 'send_spoken', providers: { ...translate.providers, deepseek: { ...translate.providers.deepseek, has_key: true, hasApiKey: true } } });
  const speech = {
    provider: variant === 'none' ? '' : 'bailian', providers: { bailian: 'Alibaba Cloud Bailian', tencent: 'Tencent Cloud' }, keySource: variant === 'set' ? 'saved' : 'none', has_key: variant === 'set', key_from: variant === 'set' ? 'bailian' : null,
    region: 'beijing', regions: { beijing: { label: 'China (Beijing)', endpoint: 'wss://dashscope.example/ws' } }, language: 'zh', languages: { zh: 'Chinese' },
    model: 'paraformer-realtime-v2', noiseThreshold: 0.5, hotwords: 'T-Agent\ntcli', vocabularyId: '', endpoint: '',
  };
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const { pathname } = url;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (pathname === '/js/voice-input.js') return route.fulfill({ contentType: 'application/javascript', body: '' }); // the stand-in above
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (method !== 'GET') calls.push({ method, pathname, body: route.request().postDataJSON() });
    if (pathname === '/auth/me') return json({ effective_work_dir: '/home/t/tasks' });
    if (pathname === '/api/translate/config') {
      if (method === 'PUT') {
        const body = route.request().postDataJSON();
        if (body.provider) { translate.provider = body.provider; translate.providers[body.provider].model = body.model; } else Object.assign(translate, body); // a send setting is saved alone
      }
      return json(translate);
    }
    if (pathname === '/api/speech/config') return json(speech);
    // A linked device, so the scope labels are drawn (the audit's state: translation was last changed on K01).
    if (pathname === '/api/settings-sync') {
      return json({
        supported: true, scopes: { translate: 'shared', voice: 'shared' },
        keys: [{ key: 'translate', scope: 'shared', updated_at: new Date(Date.now() - 5 * 60000).toISOString(), updated_by_name: 'K01', synced_peers: ['K01'], pending_peers: [] }],
        peers: [{ name: 'K01', online: true, last_sync_at: new Date().toISOString() }],
      });
    }
    if (pathname === '/api/speech/test') return json({ ok: true });
    if (/\/task-groups$/.test(pathname)) return json([{ key: 'doing', name: 'Doing', sort_order: 1 }]);
    if (pathname === '/api/tasks' && method === 'GET') return json([]);
    if (pathname === '/api/remote-servers') return json([]);
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.actions.openSettings);
  const open = id => page.evaluate(target => window.H5UI.actions.openSettings(target), id);
  const press = locator => (wide ? locator.click() : locator.tap());
  await open('translation');
  await page.waitForFunction(() => document.querySelector('#h5-sec-translate .h5-row-state')?.textContent && document.querySelector('#h5-sec-voice .h5-row-state')?.textContent && document.getElementById('h5-vi-noise'), null, SHORT);
  await settled(page);
  return { context, page, calls, pageErrors, open, press };
}

const SECTIONS = ['translate', 'voice'];
const line = (page, sec) => page.locator(`#h5-sec-${sec} .h5-row-line`).first();
const openRows = page => page.evaluate(ids => ids.filter(id => document.querySelector(`#h5-sec-${id} .h5-row-line`).getAttribute('aria-expanded') === 'true'), SECTIONS);
const stateOf = (page, sec) => page.locator(`#h5-sec-${sec} .h5-row-state`).first().textContent();
const descOf = async (page, sec) => (await page.locator(`#h5-sec-${sec} .h5-form-row`).first().locator('.h5-row-line .h5-setting-hint').count()) ? page.locator(`#h5-sec-${sec} .h5-form-row .h5-row-line .h5-setting-hint`).first().textContent() : '';
const shot = async (page, name) => { if (SHOTS) { await settled(page); await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); } };
const contentHeight = page => page.evaluate(() => Math.round(document.getElementById('h5-set-translation').getBoundingClientRect().height));
const columns = (page, sec) => page.locator(`#h5-sec-${sec} .h5-field-grid`).evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length);
const sideways = page => page.evaluate(() => [...document.querySelectorAll('#h5-set-translation *')].filter(node => {
  const box = node.getBoundingClientRect();
  return box.width > 1 && box.right > document.documentElement.clientWidth + 1 && !node.closest('[hidden]');
}).map(node => node.id || node.className));
const smallTargets = page => page.evaluate(() => [...document.querySelectorAll('#h5-set-translation :is(button, input:not([type="checkbox"]), textarea:not([aria-hidden="true"]), select, .h5-switch-row)')]
  .map(node => ({ node, box: (node.closest('.MuiInputBase-root') || node).getBoundingClientRect() }))
  .filter(item => item.box.height > 0 && item.box.height < 43.5 && !item.node.closest('[hidden]') && !item.node.closest('.MuiSwitch-root'))
  .map(item => `${item.node.id || item.node.textContent}: ${item.box.height}`));

const NOT_SAVED = '\u672a\u4fdd\u5b58';

async function check(browser, wide, zh) {
  const size = `${wide ? 'computer' : 'phone'}${zh ? ' zh' : ''}`;
  const name = `${wide ? 'pc' : 'phone'}-${zh ? 'zh' : 'en'}`;
  const notSaved = zh ? NOT_SAVED : 'Not saved';
  const t = await openPage(browser, wide, zh);
  const { page, press } = t;
  assert.deepEqual(await openRows(page), [], `${size}: every row is closed at first`);
  assert.equal(await stateOf(page, 'translate'), 'DeepSeek');
  assert.equal(await descOf(page, 'translate'), zh ? 'deepseek-chat \u00b7 \u53d1\u9001\u524d\u5148\u68c0\u67e5' : 'deepseek-chat \u00b7 review before sending');
  if (!zh) {
    assert.equal(await stateOf(page, 'voice'), 'Alibaba Cloud Bailian');
    assert.equal(await descOf(page, 'voice'), 'China (Beijing) \u00b7 Chinese \u00b7 paraformer-realtime-v2');
  }
  const closed = await contentHeight(page);
  console.log(`${size}: the page with every row closed is ${closed}px high`);
  assert.ok(closed <= (wide ? 340 : 440), `${size}: ${closed}px`);
  assert.deepEqual(await sideways(page), [], `${size}: no sideways scroll`);
  await shot(page, `${name}-1-closed`);

  // The voice switch acts at once, without Save.
  await press(page.locator('#h5-vi-enabled'));
  assert.deepEqual(await page.evaluate(() => window.voiceCalls), [['enabled', false]], `${size}: the switch takes effect at once`);
  await press(page.locator('#h5-vi-enabled'));

  // A press opens the translation row; the fields.
  await press(line(page, 'translate'));
  assert.deepEqual(await openRows(page), ['translate'], `${size}: a press on the line opens the row`);
  assert.equal(await columns(page, 'translate'), wide ? 2 : 1, `${size}: the fields`);
  await settled(page);
  console.log(`${size}: with the translation form open ${await contentHeight(page)}px`);
  await shot(page, `${name}-2-translate`);
  if (!wide) assert.deepEqual(await smallTargets(page), [], `${size}: every control has a 44px target`);
  if (!wide) for (const sec of SECTIONS) assert.ok((await line(page, sec).boundingBox()).height >= 48, `${size}: the line of ${sec}`);
  assert.equal(await page.locator('#h5-tr-hint').isVisible(), false, `${size}: How it works is closed`);

  // Opening the second closes the first; its typed text stays and the closed row says so.
  await page.locator('#h5-tr-model').fill('typed-model');
  await line(page, 'voice').focus();
  await page.keyboard.press('Enter');
  assert.deepEqual(await openRows(page), ['voice'], `${size}: Enter opens a row and the other one closes`);
  assert.equal(await stateOf(page, 'translate'), notSaved, `${size}: the closed row says it has edits`);
  assert.equal(await columns(page, 'voice'), wide ? 2 : 1, `${size}: the voice fields`);
  await settled(page);
  console.log(`${size}: with the voice form open ${await contentHeight(page)}px`);
  await shot(page, `${name}-3-voice`);
  if (!wide) assert.deepEqual(await smallTargets(page), [], `${size}: every control of the voice form has a 44px target`);
  assert.deepEqual(await sideways(page), [], `${size}: no sideways scroll with a form open`);
  await page.keyboard.press('Space'); // the focus is still on the voice line: it closes
  assert.deepEqual(await openRows(page), [], `${size}: Space closes it`);
  await line(page, 'translate').focus();
  await page.keyboard.press('Space');
  assert.deepEqual(await openRows(page), ['translate'], `${size}: Space opens a row`);
  assert.equal(await page.inputValue('#h5-tr-model'), 'typed-model', `${size}: the typed text is still there`);

  // Save, then Delete all settings and Test send their requests.
  await press(page.locator('#h5-tr-save'));
  await page.waitForFunction(() => !document.getElementById('h5-tr-feedback').hidden, null, SHORT);
  await press(page.locator('#h5-tr-clear'));
  await press(page.locator('#h5-confirm-accept'));
  await page.waitForFunction(() => !document.querySelector('#h5-confirm'), null, SHORT);

  // Deep links open their row.
  await t.open('voice');
  await page.waitForFunction(() => document.querySelector('#h5-sec-voice .h5-row-line').getAttribute('aria-expanded') === 'true', null, SHORT);
  assert.deepEqual(await openRows(page), ['voice'], `${size}: openSettings('voice') opens its row`);
  await page.waitForFunction(() => !document.getElementById('h5-vi-test').disabled, null, SHORT);
  await press(page.locator('#h5-vi-test'));
  await page.waitForFunction(() => document.getElementById('h5-vi-test-result').textContent.length > 0, null, SHORT);
  await page.locator('#h5-vi-model').fill('asr-2');
  await press(page.locator('#h5-vi-save'));
  await page.waitForFunction(() => !document.getElementById('h5-vi-feedback').hidden, null, SHORT);
  await press(page.locator('#h5-vi-clear'));
  await press(page.locator('#h5-confirm-accept'));
  await page.waitForFunction(() => !document.querySelector('#h5-confirm'), null, SHORT);
  await t.open('translate');
  await page.waitForFunction(() => document.querySelector('#h5-sec-translate .h5-row-line').getAttribute('aria-expanded') === 'true', null, SHORT);
  assert.deepEqual(await openRows(page), ['translate'], `${size}: openSettings('translate') opens its row`);
  const sent = t.calls.filter(call => /^\/api\/(translate|speech)\//.test(call.pathname)).map(call => `${call.method} ${call.pathname}`);
  assert.deepEqual(sent, ['PUT /api/translate/config', 'DELETE /api/translate/config', 'POST /api/speech/test', 'PUT /api/speech/config', 'DELETE /api/speech/config'], `${size}: the requests`);

  // The microphone row: the switches of this device and the start delays.
  await press(page.locator('#h5-vi-mic-title'));
  assert.equal(await page.locator('#h5-vi-stay').isVisible(), true, `${size}: the readiness switches`);
  assert.equal(await page.locator('#h5-vi-times').isVisible(), true, `${size}: the start delays`);
  if (!wide) assert.deepEqual(await smallTargets(page), [], `${size}: every control of the microphone row has a 44px target`);
  assert.deepEqual(await sideways(page), [], `${size}: no sideways scroll with the microphone row open`);
  assert.deepEqual(t.pageErrors, [], `${size}: no browser runtime errors`);
  await t.context.close();
}

// What the closed rows say for a service without a key and for nothing chosen.
async function checkStates(browser, wide) {
  const size = wide ? 'computer' : 'phone';
  for (const [variant, translateState, voiceState, hasDesc] of [['nokey', 'No key', 'No key', true], ['none', 'Not set up', 'Not set up', false]]) {
    const t = await openPage(browser, wide, false, variant);
    assert.equal(await stateOf(t.page, 'translate'), translateState, `${size} ${variant}`);
    assert.equal(await stateOf(t.page, 'voice'), voiceState, `${size} ${variant}`);
    assert.equal(Boolean(await descOf(t.page, 'translate')), hasDesc, `${size} ${variant}: the dim line`);
    assert.deepEqual(t.pageErrors, []);
    await t.context.close();
  }
}

// "When you press Send" and "When you release the mic": two rows that save what is chosen at once, and only for an engine that has them.
async function checkSends(browser, wide) {
  const size = wide ? 'computer' : 'phone';
  const old = await openPage(browser, wide, false);
  assert.equal(await old.page.locator('#h5-tr-typed-send').count(), 0, `${size}: an engine without the settings draws no row`);
  await old.context.close();
  const t = await openPage(browser, wide, false, 'sends');
  const { page } = t;
  await page.evaluate(() => window.H5UI.actions.openSettings('translation'));
  for (const [id, value, body] of [['h5-tr-typed-send', 'box', { typed_send: 'box' }], ['h5-tr-voice-release', 'box_translated', { voice_release: 'box_translated' }]]) {
    await page.locator(`#${id}`).click();
    await page.locator(`[role="option"][data-value="${value}"]`).click();
    await page.waitForFunction(target => document.getElementById(`${target}-saved`)?.textContent, id, SHORT);
    assert.deepEqual(t.calls.filter(call => call.method === 'PUT').at(-1).body, body, `${size}: ${id} is saved alone`);
  }
  assert.equal((await page.locator('#h5-tr-typed-send').textContent()).trim(), 'Translate into the box, not sent');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `send-settings-${size}.png`) });
  assert.deepEqual(t.pageErrors, []);
  await t.context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const wide of [true, false]) {
      for (const zh of [false, true]) await check(browser, wide, zh);
      await checkStates(browser, wide);
      await checkSends(browser, wide);
    }
    console.log('h5 settings translation browser test passed');
  } finally {
    await browser.close();
    fs.rmSync(TEMP, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
