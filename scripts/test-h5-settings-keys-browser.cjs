// "Keys and storage" of Settings as rows that open their form ("Settings rows" in docs/design/settings-rows.md), in real Chromium with every route
// mocked (the keys below are made up), at computer size (1440x900, a mouse) and phone size (390x844, touch), in English and Chinese:
// - every form row is closed at first; a press on its line, Enter and Space open it; opening a second one closes the first, whose typed text stays;
//   the closed row then says "Not saved"; a deep link opens its row;
// - two fields beside each other on the computer and one a row on the phone; "How it works" opens and closes; the storage switch sends at once;
// - the height of the page with every row closed, 44px touch targets on the phone, no sideways scroll.
// SCREENSHOTS=<dir> saves the pictures.
const { chromium } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { settled } = require('./browser-test-wait.cjs');

const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-settings-keys-'));
process.env.T_AGENT_DATA_DIR = TEMP;

const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.SCREENSHOTS || '';
const SHORT = { timeout: 5000 };
const REGIONS = [{ id: 'cn', label: 'China', host: 'open.bigmodel.cn' }, { id: 'intl', label: 'International', host: 'api.z.ai' }];

async function openPage(browser, wide, zh) {
  const viewport = wide ? { width: 1440, height: 900 } : { width: 390, height: 844 };
  const context = await browser.newContext({ viewport, ...(wide ? {} : { isMobile: true, hasTouch: true }), ...(SHOTS ? { deviceScaleFactor: wide ? 1 : 2 } : {}) });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(language => {
    if (language) localStorage.setItem('ta-lang', language);
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
  }, zh ? 'zh' : '');
  const calls = [];
  const oss = { provider: 'oss', region: 'oss-cn-hangzhou', bucket: 't-agent-files', accessKeyId: 'LTAI5tExampleKeyId', hasAccessKeySecret: true, prefix: 'uploads/', publicBaseUrl: 'https://files.example.com' };
  const cos = { region: '', bucket: '', accessKeyId: '', hasAccessKeySecret: false, prefix: '', publicBaseUrl: '' };
  let uploadProvider = 'oss';
  const claude = prefix => ({ model: `${prefix}-pro`, small_model: `${prefix}-flash`, default_model: `${prefix}-pro`, default_small_model: `${prefix}-flash` });
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const { pathname } = url;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (/\/api\/learn\/speech\/bailian-key$/.test(pathname) && method === 'DELETE') { calls.push({ method, pathname }); return json({ bailian: { ready: false, reason: 'no_key', has_key: false, workspace: '' } }); }
    if (method !== 'GET') calls.push({ method, pathname, body: route.request().postDataJSON() });
    if (pathname === '/auth/me') return json({ effective_work_dir: '/home/t/tasks' });
    if (pathname === '/api/oss/upload-provider') uploadProvider = route.request().postDataJSON().uploadProvider;
    if (pathname === '/api/oss/config' || pathname === '/api/oss/upload-provider') return json({ providers: { oss, cos }, uploadProvider });
    if (pathname === '/api/oss/agent-access') return json({ enabled: true });
    if (pathname === '/api/agent-backends/settings') {
      return json({ backends: {
        deepseek: { label: 'DeepSeek', keySet: true, keySource: 'own', claude: claude('deepseek') },
        glm: { label: 'GLM', keySet: false, keySource: null, codingPlanKeySet: true, region: 'cn', regions: REGIONS, claude: claude('glm') },
      } });
    }
    if (pathname === '/api/learn/settings') return json({ voice_region: 'beijing' });
    if (/\/api\/learn\/speech\/status$/.test(pathname)) return json({ bailian: { ready: true, has_key: true, workspace: 'ws-example' } });
    if (/\/task-groups$/.test(pathname)) return json([{ key: 'doing', name: 'Doing', sort_order: 1 }]);
    if (pathname === '/api/tasks' && method === 'GET') return json([]);
    if (pathname === '/api/remote-servers') return json([]);
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.actions.openSettings);
  const open = id => page.evaluate(target => window.H5UI.actions.openSettings(target), id);
  const press = locator => (wide ? locator.click() : locator.tap());
  return { context, page, calls, pageErrors, open, press };
}

const FORMS = ['cos', 'oss', 'deepseek', 'glm', 'bailian'];
const line = (page, sec) => page.locator(`#h5-sec-${sec} .h5-row-line`);
const expanded = (page, sec) => line(page, sec).getAttribute('aria-expanded');
const openRows = page => page.evaluate(ids => ids.filter(id => document.querySelector(`#h5-sec-${id} .h5-row-line`).getAttribute('aria-expanded') === 'true'), FORMS);
const shot = async (page, name) => { if (SHOTS) { await settled(page); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
// The height of the page's own content: the two parts, from the top of the first to the end of the last.
const contentHeight = page => page.evaluate(() => {
  const group = document.getElementById('h5-set-keys-storage');
  return Math.round(group.getBoundingClientRect().height);
});
const columns = (page, sec) => page.locator(`#h5-sec-${sec} .h5-field-grid`).evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length);
const sideways = page => page.evaluate(() => [...document.querySelectorAll('#h5-set-keys-storage *')].filter(node => {
  const box = node.getBoundingClientRect();
  return box.width > 1 && box.right > document.documentElement.clientWidth + 1 && !node.closest('[hidden]');
}).map(node => node.id || node.className));

async function check(browser, wide, zh) {
  const size = `${wide ? 'computer' : 'phone'}${zh ? ' zh' : ''}`;
  const name = `${wide ? 'pc' : 'phone'}-${zh ? 'zh' : 'en'}`;
  const t = await openPage(browser, wide, zh);
  const { page, press } = t;
  await t.open('keys-storage');
  await page.waitForFunction(() => document.querySelector('#h5-sec-glm .h5-row-state')?.textContent && document.querySelector('#h5-sec-oss .h5-row-state')?.textContent && document.querySelector('#h5-sec-bailian .h5-row-state')?.textContent && document.getElementById('h5-learn-voice-key-saved'), null, SHORT);
  await settled(page);
  assert.deepEqual(await openRows(page), [], `${size}: every row is closed at first`);
  const height = await contentHeight(page);
  console.log(`${size}: the page with every row closed is ${height}px high`);
  assert.ok(height < (wide ? 640 : 700), `${size}: ${height}px`);
  assert.deepEqual(await sideways(page), [], `${size}: no sideways scroll`);
  await shot(page, `${name}-1-closed`);

  await press(line(page, 'oss'));
  assert.equal(await expanded(page, 'oss'), 'true', `${size}: a press on the line opens the row`);
  assert.equal(await page.locator('#h5-sec-oss .h5-row-form').getAttribute('role'), 'region');
  assert.equal(await columns(page, 'oss'), wide ? 2 : 1, `${size}: the fields`);
  await settled(page);
  const openHeight = await contentHeight(page);
  console.log(`${size}: with the OSS form open ${openHeight}px`);
  await shot(page, `${name}-2-oss`);
  const how = page.locator('#h5-sec-oss .h5-how-button');
  assert.equal(await page.locator('#h5-oss-hint').isVisible(), false, `${size}: How it works is closed`);
  await press(how);
  assert.equal(await how.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('#h5-oss-hint').isVisible(), true, `${size}: How it works opens`);
  await press(how);
  assert.equal(await page.locator('#h5-oss-hint').isVisible(), false, `${size}: and closes`);

  if (!wide) {
    const small = await page.evaluate(() => [...document.querySelectorAll('#h5-set-keys-storage :is(button, input:not([type="checkbox"]), .MuiSelect-select, .h5-switch-row)')]
      .map(node => ({ node, box: (node.closest('.MuiInputBase-root') || node).getBoundingClientRect() }))
      .filter(item => item.box.height > 0 && item.box.height < 43.5 && !item.node.closest('[hidden]') && !item.node.closest('.MuiSwitch-root'))
      .map(item => `${item.node.id || item.node.textContent}: ${item.box.height}`));
    assert.deepEqual(small, [], `${size}: every control has a 44px target`);
    for (const sec of FORMS) assert.ok((await line(page, sec).boundingBox()).height >= 48, `${size}: the line of ${sec}`);
  }

  // Typed text stays while another row is open, and the closed row says so.
  await page.locator('#h5-oss-bucket').fill('typed-bucket');
  await line(page, 'glm').focus();
  await page.keyboard.press('Enter');
  assert.deepEqual(await openRows(page), ['glm'], `${size}: Enter opens a row and the other one closes`);
  const notSaved = zh ? '\u672a\u4fdd\u5b58' : 'Not saved';
  assert.equal(await page.locator('#h5-sec-oss .h5-row-state').textContent(), notSaved, `${size}: the closed row says it has edits`);
  assert.equal(await columns(page, 'glm'), wide ? 2 : 1, `${size}: the GLM fields`);
  await settled(page);
  await shot(page, `${name}-3-glm`);
  await page.locator('#h5-sec-oss').scrollIntoViewIfNeeded();
  await page.keyboard.press('Space'); // the focus is still on the GLM line: it closes
  assert.deepEqual(await openRows(page), [], `${size}: Space closes it`);
  await shot(page, `${name}-4-not-saved`);
  await line(page, 'oss').focus();
  await page.keyboard.press('Space');
  assert.deepEqual(await openRows(page), ['oss'], `${size}: Space opens a row`);
  assert.equal(await page.inputValue('#h5-oss-bucket'), 'typed-bucket', `${size}: the typed text is still there`);
  assert.notEqual(await page.locator('#h5-sec-oss .h5-row-state').textContent(), notSaved, `${size}: an open row shows its usual state`);

  // The storage switch sends at once.
  await press(page.locator('#h5-oss-enabled'));
  await page.waitForFunction(() => !document.getElementById('h5-oss-enabled').checked, null, SHORT);
  assert.deepEqual(t.calls.filter(call => call.pathname === '/api/oss/upload-provider').map(call => call.body), [{ uploadProvider: '' }], `${size}: the switch sends at once`);

  // Deep links open their row; a part without a form leaves the open one.
  for (const sec of ['deepseek', 'oss', 'cos', 'bailian', 'glm']) {
    await t.open(sec);
    await page.waitForFunction(id => document.querySelector(`#h5-sec-${id} .h5-row-line`).getAttribute('aria-expanded') === 'true', sec, SHORT);
    assert.deepEqual(await openRows(page), [sec], `${size}: openSettings('${sec}') opens its row`);
  }
  await t.open('oss-agent-card');
  await settled(page);
  assert.deepEqual(await openRows(page), ['glm'], `${size}: a link to the tcli switch only brings it into view`);
  await t.open('bailian');
  await page.locator('#h5-bailian-region').waitFor({ state: 'visible' });
  await settled(page);
  assert.equal(await page.locator('#h5-bailian-region').inputValue(), 'beijing');
  assert.equal(await page.locator('#h5-learn-voice-key-remove').isVisible(), true, `${size}: the key block is in the form`);
  assert.match(await page.locator('#h5-sec-bailian .h5-row-line').textContent(), /ws-example/);
  await shot(page, `${name}-5-bailian`);
  await page.locator('#h5-bailian-region').selectOption('singapore');
  await page.waitForFunction(() => document.getElementById('h5-bailian-feedback').textContent, null, SHORT);
  assert.deepEqual(t.calls.filter(call => call.pathname === '/api/learn/settings').map(call => call.body), [{ voice_region: 'singapore' }], `${size}: the region is saved when chosen`);
  // Without a key the fields are there, and edits make the closed row say so.
  await press(page.locator('#h5-learn-voice-key-remove'));
  await page.locator('#h5-learn-voice-workspace').fill('ws-typed');
  await press(line(page, 'bailian'));
  assert.equal(await page.locator('#h5-sec-bailian .h5-row-state').textContent(), notSaved, `${size}: Bailian's edits`);
  assert.deepEqual(await sideways(page), [], `${size}: no sideways scroll with a form open`);
  assert.deepEqual(t.pageErrors, [], `${size}: no browser runtime errors`);
  await t.context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const wide of [true, false]) for (const zh of [false, true]) await check(browser, wide, zh);
    console.log('h5 settings keys browser test passed');
  } finally {
    await browser.close();
    fs.rmSync(TEMP, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
