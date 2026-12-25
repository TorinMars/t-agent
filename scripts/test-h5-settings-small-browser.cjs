// Settings as rows, the small groups ("Usage recording, Phone and Mac apps, Changes by agent sessions, Version and updates, Environment" in
// docs/design/settings-rows.md) in real Chromium with a stubbed server, on a computer (1440x900, a mouse) and a phone (390x844, touch), in English and
// Chinese. Checks: each group's parts and rows; each switch saves and a refusal goes back with the reason on the row; each action does what it did
// (Clear asks first, Export downloads, Copy, the pairing code, Undo, "Show all", Check for updates, Check again); "How it works" and "All tools" open in
// place; the search and the old links land on the parts; no sideways scroll; 44px targets on touch. It prints each group's height.
// H5_SHOT_DIR=<dir> saves a screenshot of each group, whole.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { addShell } = require('./h5-shell-test-script.cjs');
const { settled } = require('./browser-test-wait.cjs');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.H5_SHOT_DIR || '';
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const html = read('public/h5.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, '');
const zhWords = (() => { // the page's Chinese words, so that no Chinese is written here
  const words = {};
  require('node:vm').runInNewContext(read('public/js/i18n-zh-ui.js'), { I18n: { add: entries => Object.assign(words, entries) } });
  return words;
})();

// The server, inside the page. `window.refuse['PUT /path']` = { error } makes that request fail.
function mockServer() {
  const NOW = Date.now();
  const H = 3600000;
  const ago = m => new Date(NOW - m * 60000).toISOString();
  window.calls = [];
  window.refuse = {};
  const report = ({ claude = '2.1.355', swift = '6.0', git = '2.50.1' } = {}) => ({ checked_at: NOW, platform: 'darwin', tools: [
    { id: 'node', name: 'Node.js', status: 'ok', value: 'v24.22.0' }, { id: 'git', name: 'git', status: 'ok', value: git }, { id: 'claude', name: 'Claude Code', status: 'ok', value: claude },
    swift ? { id: 'swift', name: 'Swift (Mac app)', status: 'ok', value: swift } : { id: 'swift', name: 'Swift (Mac app)', status: 'missing', value: '', fix: 'Install the Xcode Command Line Tools: `xcode-select --install`' },
  ] });
  const top = [['h5-translate-button', 1284], ['h5-cycle', 612], ['h5-commands', 388]].map(([key, count]) => ({ key, count, surfaces: [{ surface: 'bottom-row', count }], layouts: { wide: count, narrow: 0 }, details: [] }));
  const changes = Array.from({ length: 14 }, (_, i) => ({
    ...[
      { title: 'Daily goal', subject: '', session: 'Fix login', engine: 'Home Mac', result: 'allowed_once', undoable: true },
      { title: 'Access alerts', subject: '', session: 'Refactor the settings screen of the web page', engine: 'K01', result: 'denied', answered_on: { name: 'K01' } },
      { title: 'Pinned apps', subject: 'Learn', session: 'Release notes', engine: 'Home Mac', result: 'applied', undone_at: ago(2000) },
    ][i % 3], id: i + 1, at: ago(60 + i * 700),
  }));
  const routes = {
    '/auth/me': { work_dir: null, effective_work_dir: '/Users/me/t-agent/tasks', access_mode: 'remote', authenticator_bound: true, listen_host: '0.0.0.0' },
    '/api/settings-sync': { supported: true, scopes: { 'usage-record': 'shared', 'usage-time-record': 'shared' }, keys: [], peers: [{ name: 'K01', online: true, supported: true, last_sync_at: ago(2), last_error: null }] },
    '/api/device-settings/devices': { devices: [{ id: 2, name: 'K01', online: true, supported: true, environment: true }, { id: 3, name: 'Old Mac', online: true, supported: false, environment: false }] },
    '/api/remote-servers': [{ id: 2, name: 'K01', base_url: 'tunnel://l2', status: 'online', remote_version: '2.356.1' }],
    '/api/system/version': { app_version: '2.356.1', boot_id: 'b1' },
    '/api/system/update-status': { status: 'available', local_version: '2.356.1', remote_version: '2.357.0' },
    '/api/system/android-app': { available: true, version: '2.356.1', size: 18000000, file_name: 't-agent-2.356.1.apk', release_url: 'https://github.com/owner/repo/releases/tag/v2.356.1' },
    '/api/system/app-info': { addresses: [{ url: 'http://127.0.0.1:3000', label: 'This computer' }, { url: 'http://192.168.1.20:3000', label: 'Local network (en0)' }], app: { installed: true, path: '/Users/me/Applications/T-Agent.app', version: '2.300.0', matches_server: false }, server: { version: '2.356.1', install_dir: '/Users/me/t-agent' } },
    '/api/main-engine': { main: { instance_id: 'i-home', name: 'Home Mac', self: true, online: true, linked: true, supported: true }, candidates: [] },
    '/api/agent-changes': { changes },
    '/api/ui-events/settings': { enabled: true },
    '/api/ui-events/summary': { enabled: true, days: 30, total: 3500, data: { count: 14208, first_at: NOW - 30 * 24 * H, retention_days: 90, bytes: 1800000 }, where: {}, top, unused: 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi'.split(' ').map(word => ({ key: `h5-thing-${word}`, surface: 'header', layouts: ['wide'] })) },
    '/api/usage-time/settings': { usage_time_record: false },
    '/api/environment/tools': report(),
    '/api/device-settings/2/environment/tools': report({ claude: '2.1.310', swift: '', git: '2.39.5' }),
    '/api/apps': { platform: 'web', apps: [], pins: { order: [], bar: null, rail: [] } },
    '/api/attention': { items: [], host: 'mac' },
    '/api/system/version-skew': { skew: false },
    '/api/system/engine-name': { name: 'Home Mac', default_name: 'home', custom: true },
  };
  window.EventSource = class extends EventTarget { constructor(u) { super(); this.url = u; this.readyState = 0; } close() {} };
  window.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    const p = String(url).split('?')[0];
    window.calls.push({ method, url: String(url) });
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    if (window.refuse[`${method} ${p}`]) return reply(window.refuse[`${method} ${p}`], 500);
    if (method === 'PUT' && (p === '/api/ui-events/settings' || p === '/api/usage-time/settings')) { routes[p] = JSON.parse(options.body); return reply(routes[p]); }
    if (method === 'DELETE') return reply({ ok: true });
    if (method === 'POST' && /^\/api\/agent-changes\/\d+\/undo$/.test(p)) {
      const change = routes['/api/agent-changes'].changes.find(item => item.id === Number(p.split('/')[3]));
      change.undoable = false;
      change.undone_at = ago(0);
      return reply({ ok: true });
    }
    if (method === 'POST' && p === '/api/system/app-pairing') return reply({ link: 't-agent://pair?d=abc', expires_at: Date.now() + 300000, urls: ['https://t01.example.com'], qr_svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="5" height="5"/></svg>' });
    if (routes[p]) return reply(routes[p]);
    return reply({ error: 'NOT_FOUND' }, 404);
  };
}

const GROUPS = ['usage-recording', 'phone-mac-apps', 'agent-changes', 'version-updates', 'environment'];

async function openPage(browser, { touch, zh }) {
  const context = await browser.newContext({
    viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 900 }, ...(touch ? { isMobile: true, hasTouch: true } : {}),
    ...(SHOTS && touch ? { deviceScaleFactor: 3 } : {}), permissions: [], acceptDownloads: true,
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://app.test/', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.route('http://app.test/api/**', route => route.fulfill({ contentType: 'application/json', headers: { 'Content-Disposition': 'attachment' }, body: '{}' }));
  await page.goto('http://app.test/');
  await page.evaluate(lang => { if (lang) localStorage.setItem('ta-lang', lang); }, zh ? 'zh' : '');
  await page.addStyleTag({ content: read('public/css/h5.css') });
  await page.evaluate(mockServer);
  await page.evaluate(() => { window.copied = []; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.copied.push(text); } } }); });
  for (const file of ['public/js/local-keys.js', 'public/js/i18n.js', 'public/js/i18n-zh-ui.js', 'public/js/i18n-zh-server.js', 'public/js/i18n-zh-extra.js']) await page.addScriptTag({ content: read(file) });
  await addShell(page);
  await page.evaluate(() => {
    let seq = 0;
    window.updates = 0;
    window.H5UI.set({ sources: [{ key: 'local', label: '', name: 'Home Mac', offline: false, instanceId: 'i-home' }] });
    window.H5UI.actions.openUpdate = () => { window.updates += 1; };
    window.H5UI.actions.openSettings = group => window.H5UI.set({ settingsOpen: true, settingsTarget: group ? { id: group, seq: ++seq } : null });
    window.H5UI.actions.closeSettings = () => window.H5UI.set({ settingsOpen: false, settingsTarget: null });
  });
  return { context, page, errors };
}

async function openGroup(page, id, group = id) {
  await page.evaluate(() => window.H5UI.actions.closeSettings());
  await page.waitForFunction(() => !document.getElementById('h5-settings'));
  await page.evaluate(target => window.H5UI.actions.openSettings(target), id);
  await page.locator(`#h5-set-${group}`).waitFor({ state: 'visible' });
  await settled(page);
}

const parts = (page, group) => page.locator(`#h5-set-${group} .h5-setting-part:visible > div:first-child h3`).allTextContents();
const press = (touch, locator) => (touch ? locator.tap() : locator.click());

async function noSideways(page, group, label) {
  const wide = await page.evaluate(id => {
    const right = document.documentElement.clientWidth + 0.5;
    return [...document.getElementById(id).querySelectorAll('*')].filter(el => el.checkVisibility() && !el.closest('#h5-env-table-wrap') && el.getBoundingClientRect().right > right).map(el => el.id || String(el.className).slice(0, 50));
  }, `h5-set-${group}`);
  assert.deepEqual(wide, [], `nothing wider than the screen (${label})`);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no sideways scroll (${label})`);
}

async function targets(page, group) {
  const small = await page.evaluate(id => [...document.getElementById(id).querySelectorAll('button, a[href], .h5-switch-row')]
    .filter(el => el.checkVisibility() && el.getClientRects().length && !el.closest('.MuiSwitch-root'))
    .map(el => { const box = el.getBoundingClientRect(); return { id: el.id || String(el.className).slice(0, 60), w: Math.round(box.width), h: Math.round(box.height) }; })
    .filter(box => box.h < 44 || box.w < 44), `h5-set-${group}`);
  assert.deepEqual(small, [], `touch targets of at least 44px (${group})`);
}

async function shoot(page, name, group) {
  if (!SHOTS) return;
  const size = page.viewportSize();
  const height = await page.evaluate(id => Math.round(document.getElementById(id).getBoundingClientRect().height), `h5-set-${group}`);
  await page.setViewportSize({ width: size.width, height: Math.max(size.height, Math.ceil((height + 200) / 0.86)) });
  await settled(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  await page.setViewportSize(size);
  await settled(page);
}

async function usage(page, touch) {
  await openGroup(page, 'usage-recording');
  await page.locator('#h5-usage-top .h5-usage-row').first().waitFor();
  assert.deepEqual(await parts(page, 'usage-recording'), ['Button use', 'Most used · last 30 days', 'Not used in 30 days', 'Time']);
  assert.equal(await page.locator('#h5-set-usage-recording .h5-setting-part').first().locator('.h5-row').count(), 2, 'the switch and the data');
  // "How it works" opens in place.
  const how = page.locator('#h5-sec-usage-record .h5-how-button');
  assert.equal(await page.locator('#h5-usage-record-how').isVisible(), false);
  await press(touch, how);
  await page.locator('#h5-usage-record-how').waitFor({ state: 'visible' });
  assert.match(await page.locator('#h5-usage-record-how').textContent(), /Never what you type/);
  await press(touch, how);
  // Each switch saves; a refusal goes back, with the reason on the row.
  for (const [id, route, part] of [['h5-usage-enabled', '/api/ui-events/settings', 'usage-record'], ['h5-usage-time-enabled', '/api/usage-time/settings', 'usage-time-record']]) {
    const box = page.locator(`#${id}`);
    await page.waitForFunction(value => !document.getElementById(value).disabled, id);
    const before = await box.isChecked();
    await press(touch, box);
    await page.waitForFunction(([value, was]) => document.getElementById(value).checked !== was && !document.getElementById(value).disabled, [id, before]);
    await page.evaluate(path_ => { window.refuse[`PUT ${path_}`] = { error: 'INTERNAL_ERROR' }; }, route);
    await press(touch, box);
    await page.locator(`#${id}-error`).waitFor();
    assert.equal(await box.isChecked(), !before, 'the stored value is back');
    assert.ok((await page.locator(`#h5-sec-${part} #${id}-error`).textContent()).length > 0);
    await page.evaluate(() => { window.refuse = {}; });
  }
  // "Show all" of the unused controls, the layout choice.
  assert.equal(await page.locator('.h5-usage-chip').count(), 12);
  await press(touch, page.locator('#h5-usage-unused-more'));
  assert.equal(await page.locator('.h5-usage-chip').count(), 14);
  await press(touch, page.locator('#h5-usage-layout-phone'));
  await page.waitForFunction(() => window.calls.some(call => call.url.includes('layout=narrow')));
  // Export links, and Clear asks first.
  assert.equal(await page.locator('#h5-usage-export').getAttribute('href'), '/api/ui-events/export');
  assert.equal(await page.locator('#h5-usage-time-export-csv').getAttribute('href'), '/api/usage-time/export?table=time&format=csv');
  for (const prefix of ['h5-usage', 'h5-usage-time']) {
    await press(touch, page.locator(`#${prefix}-clear`));
    await page.locator(`#${prefix}-clear-dialog`).waitFor({ state: 'visible' });
    await settled(page);
    await press(touch, page.locator(`#${prefix}-clear-cancel`));
    await page.locator(`#${prefix}-clear-dialog`).waitFor({ state: 'hidden' });
  }
  assert.equal(await page.evaluate(() => window.calls.filter(call => call.method === 'DELETE').length), 0);
}

async function apps(page, touch) {
  await openGroup(page, 'phone-mac-apps');
  await page.locator('#h5-android-app-download').waitFor();
  await page.locator('#h5-sec-mac-app').waitFor();
  assert.deepEqual(await parts(page, 'phone-mac-apps'), ['Mac app', 'iPhone app', 'Android app']);
  assert.equal(await page.locator('#h5-mac-app-state').textContent(), 'Older than the server: rebuild it');
  assert.equal(await page.locator('#h5-sec-android-app .h5-app-state').textContent(), 'Ready to download');
  assert.equal(await page.locator('#h5-sec-android-app .MuiButton-contained').count(), 0, 'no contained button');
  assert.equal(await page.locator('#h5-android-app-download').getAttribute('href'), '/api/system/android-app/apk');
  await press(touch, page.locator('#h5-mac-app-command-copy'));
  await page.waitForFunction(() => document.getElementById('h5-mac-app-command-copy').textContent === 'Copied');
  await press(touch, page.locator('#h5-android-app-pair'));
  await page.locator('#h5-android-app-qr').waitFor();
  assert.equal(await page.locator('#h5-android-app-copy').textContent(), 'Copy setup link');
}

async function changes(page, touch) {
  await openGroup(page, 'agent-changes');
  await page.locator('.h5-agent-changes .h5-row').first().waitFor();
  assert.deepEqual(await parts(page, 'agent-changes'), ['Changes']);
  assert.equal(await page.locator('.h5-agent-changes .h5-row').count(), 10, 'a long list shows its first rows');
  assert.match(await page.locator('.h5-agent-changes .h5-row').first().innerText(), /Daily goal[\s\S]*1 h ago[\s\S]*Fix login · Home Mac/);
  await press(touch, page.locator('#h5-agent-changes-all'));
  await page.waitForFunction(() => document.querySelectorAll('.h5-agent-changes .h5-row').length === 14);
  await page.evaluate(() => { window.refuse['POST /api/agent-changes/1/undo'] = { error: 'CHANGED_SINCE' }; });
  const first = page.locator('.h5-agent-changes .h5-row[data-change-id="1"]');
  await press(touch, first.getByRole('button', { name: 'Undo' }));
  await page.locator('#h5-agent-changes-feedback', { hasText: 'It was changed again since' }).waitFor();
  await page.evaluate(() => { window.refuse = {}; });
  await press(touch, first.getByRole('button', { name: 'Undo' }));
  await page.locator('#h5-agent-changes-feedback', { hasText: 'Undone' }).waitFor();
  assert.equal(await first.getByRole('button').count(), 0);
}

async function version(page, touch) {
  await openGroup(page, 'version-updates');
  await page.locator('#h5-version-status').waitFor();
  assert.deepEqual(await parts(page, 'version-updates'), ['Version']);
  assert.equal(await page.locator('#h5-version-info').textContent(), 'v2.356.1');
  assert.equal(await page.locator('#h5-version-status').textContent(), ' · Update available v2.357.0');
  await press(touch, page.locator('#h5-version-update'));
  assert.equal(await page.evaluate(() => window.updates), 1);
}

async function environment(page, touch) {
  await openGroup(page, 'environment');
  await page.locator('.h5-env-tool').first().waitFor();
  await page.waitForFunction(() => !document.querySelector('#h5-env-check[disabled]'));
  assert.deepEqual(await parts(page, 'environment'), ['Environment']);
  assert.deepEqual(await page.locator('.h5-env-tool').evaluateAll(nodes => nodes.map(node => node.dataset.tool)), ['git', 'claude', 'swift']);
  assert.equal(await page.locator('.h5-env-unread').count(), 1, 'the older machine has a row');
  assert.equal(await page.locator('#h5-env-table').isVisible(), false);
  const line = page.locator('#h5-sec-environment .h5-form-row .h5-row-line');
  await press(touch, line);
  await page.locator('#h5-env-table').waitFor({ state: 'visible' });
  assert.equal(await line.getAttribute('aria-expanded'), 'true');
  await press(touch, page.locator('#h5-env-check'));
  await page.waitForFunction(() => window.calls.filter(call => call.method === 'POST' && call.url.endsWith('/environment/tools')).length === 2);
}

// Search results and the old links land on the parts.
async function landings(page, touch) {
  for (const [id, group, part] of [['usage-data', 'usage-recording', null], ['usage-store', 'usage-recording', 'usage-store'], ['usage-time-record', 'usage-recording', 'usage-time-record'], ['vpn', 'phone-mac-apps', 'android-app'], ['mac-app', 'phone-mac-apps', 'mac-app'], ['agent-history', 'agent-changes', 'agent-history'], ['version-info', 'version-updates', 'version-info'], ['environment', 'environment', null]]) {
    await openGroup(page, id, group);
    if (part) await page.waitForFunction(value => { const node = document.getElementById(`h5-sec-${value}`); if (!node) return false; const box = node.getBoundingClientRect(); return box.height > 0 && box.top < innerHeight && box.bottom > 0; }, part, { timeout: 10000 });
  }
  await openGroup(page, 'usage-recording');
  if (touch) return; // the search field of a phone's first page is covered by test-h5-settings-frame-browser.cjs
  await page.locator('#h5-settings-search').fill('record time');
  await page.locator('#h5-settings-result-usage-time-record').click();
  await page.waitForFunction(() => { const box = document.getElementById('h5-sec-usage-time-record').getBoundingClientRect(); return box.top < innerHeight && box.bottom > 0; });
}

async function chinese(page) {
  const word = text => { assert.ok(zhWords[text], `no Chinese for ${text}`); return zhWords[text]; };
  const check = async (group, wanted) => {
    await openGroup(page, group);
    await page.waitForTimeout(600);
    assert.deepEqual(await parts(page, group), wanted.map(word), group);
  };
  await check('usage-recording', ['Button use', 'Most used · last 30 days', 'Not used in 30 days', 'Time']);
  await check('phone-mac-apps', ['Mac app', 'iPhone app', 'Android app']);
  await check('agent-changes', ['Changes']);
  await check('version-updates', ['Version']);
  await check('environment', ['Environment']);
  assert.equal(await page.locator('.h5-env-chip[data-kind="differs"]').first().textContent(), word('Differs'));
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    for (const touch of [false, true]) {
      const where = touch ? 'phone' : 'computer';
      for (const zh of [false, true]) {
        const { context, page, errors } = await openPage(browser, { touch, zh });
        if (zh) await chinese(page);
        else {
          await usage(page, touch);
          await apps(page, touch);
          await changes(page, touch);
          await version(page, touch);
          await environment(page, touch);
          await landings(page, touch);
        }
        await page.evaluate(() => { window.refuse = {}; });
        for (const group of GROUPS) {
          await openGroup(page, group);
          await page.waitForTimeout(700);
          const height = await page.evaluate(id => Math.round(document.getElementById(id).getBoundingClientRect().height), `h5-set-${group}`);
          console.log(`  ${where} ${zh ? 'zh' : 'en'} ${group}: ${height}px`);
          await noSideways(page, group, `${where} ${zh ? 'zh' : 'en'} ${group}`);
          if (touch) await targets(page, group);
          await shoot(page, `${where}-${zh ? 'zh' : 'en'}-${group}`, group);
        }
        assert.deepEqual(errors, []);
        await context.close();
      }
    }
    console.log('h5 settings small groups browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
