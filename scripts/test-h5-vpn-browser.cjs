// "VPN (Android app)", the card of the Android app part of Settings \u2192 Info (scripts/h5-shell/Vpn.jsx; "Page" in docs/design/android-vpn.md) in real
// Chromium at 412px, with /api/vpn mocked by a small stateful engine: save an address (the card shows its hint, the counts and the time, never the address),
// change the interval alone, Update now and its failure, Remove behind a question, the profile address for another Clash app (shown once), and the Chinese
// text. H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const { openGroup } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const pageErrors = [];
const BASE = '/api/vpn';
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const SECRET_ADDRESS = 'https://sub.example.com/api/v1/client/subscribe?token=SECRET-ADDRESS-1234';

function world(over = {}) {
  return { has: false, hint: '', hours: 24, apps: { mode: 'all', count: 0 }, profile: { updated_at: null, proxies: 0, groups: [], error: null }, token: { has_token: false, created_at: null }, calls: [], bodies: [], failUpdate: false, ...over };
}
const view = w => ({ has_subscription: w.has, subscription_hint: w.hint, update_hours: w.hours, apps: w.apps, profile: w.profile, token: w.token });
const GOOD_PROFILE = { updated_at: 1790000000000, proxies: 2, groups: ['Proxy', 'Auto'], error: null };

async function serve(w, route) {
  const request = route.request();
  const { pathname } = new URL(request.url());
  const method = request.method();
  const body = () => { try { return JSON.parse(request.postData() || '{}'); } catch { return {}; } };
  if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
  if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
  if (pathname.startsWith(BASE)) {
    const rest = pathname.slice(BASE.length);
    w.calls.push(`${method} ${rest}`);
    if (method === 'GET' && rest === '/config') return json(route, view(w));
    if (method === 'PUT' && rest === '/config') {
      const input = body();
      w.bodies.push(input);
      if (typeof input.subscription_url === 'string') {
        if (input.subscription_url === '') { Object.assign(w, { has: false, hint: '', profile: { updated_at: null, proxies: 0, groups: [], error: null } }); }
        else if (!/^https?:\/\//.test(input.subscription_url)) return json(route, { error: 'VPN_URL_INVALID', message: 'The subscription address is not a valid URL' }, 400);
        else Object.assign(w, { has: true, hint: 'https://sub.example.com/\u20261234', profile: GOOD_PROFILE });
      }
      if (input.update_hours !== undefined) w.hours = input.update_hours;
      return json(route, view(w));
    }
    if (method === 'POST' && rest === '/refresh') {
      if (w.failUpdate) w.profile = { ...w.profile, error: 'The subscription address did not answer in time' };
      else w.profile = { ...GOOD_PROFILE, updated_at: GOOD_PROFILE.updated_at + 1000 };
      return json(route, view(w));
    }
    if (method === 'POST' && rest === '/token') { w.token = { has_token: true, created_at: 1790000000000 }; return json(route, { token: 'a'.repeat(64), created_at: 1790000000000 }); }
    if (method === 'DELETE' && rest === '/token') { w.token = { has_token: false, created_at: null }; return json(route, view(w)); }
    return json(route, { error: 'not mocked' }, 404);
  }
  if (pathname === '/api/system/android-app') return json(route, { available: false });
  if (pathname === '/api/system/app-info') return json(route, { addresses: [], app: null, server: { version: '2.101.0', install_dir: '/srv/t-agent' } });
  if (pathname === '/api/system/version') return json(route, { app_version: '2.101.0', boot_id: 'boot-a', engine_name: 'T01', restart: { supported: true, reason: null } });
  if (pathname === '/api/system/update-status' || pathname === '/api/system/check-update') return json(route, { status: 'current', local_version: '2.101.0', remote_version: '2.101.0', boot_id: 'boot-a', install_type: 'git', is_update_admin: true, log: [] });
  if (pathname === '/api/system/engine-name') return json(route, { name: 'T01', default_name: 't01', custom: true });
  if (pathname === '/api/remote-servers') return json(route, []);
  if (pathname === '/api/service-links') return json(route, { supported: true, links: [] });
  if (pathname === '/api/task-list/hidden-devices') return json(route, { hidden: [] });
  if (pathname === '/auth/me') return json(route, { effective_work_dir: '/home/me/tasks' });
  if (pathname === '/api/tasks') return json(route, [{ id: 1, title: 'Alpha', status: 'doing' }]);
  if (pathname === '/api/task-groups') return json(route, [{ key: 'doing', name: 'Doing', sort_order: 1 }]);
  if (pathname === '/api/tasks/terminal-activity' || pathname === '/api/tasks/terminal-subagents') return json(route, {});
  if (/^\/api\/tasks\/\d+\/terminals$/.test(pathname)) return json(route, [{ terminal_id: 'default', title: 'Terminal 1' }]);
  if (/\/terminal\/(ack|control)$/.test(pathname)) return json(route, { success: true });
  return json(route, { error: 'not mocked' }, 404);
}

const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
async function open(browser, w, { lang = 'en', app = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, acceptDownloads: true, userAgent: app ? `${ANDROID_UA} T-AgentAndroid/2.214.0` : ANDROID_UA });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(({ language, inApp }) => {
    window.WebSocket = class {
      constructor() { this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    localStorage.setItem('h5-task:local', '1');
    if (language === 'zh') localStorage.setItem('ta-lang', 'zh');
    if (inApp) for (const name of ['tagentOpen', 'tagentHaptic', 'tagentKeyboard', 'tagentApp']) window[name] = { postMessage: () => {} };
  }, { language: lang, inApp: app });
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, route => serve(w, route));
  await page.goto(`${ORIGIN}/h5`);
  await page.locator('#h5-open-tasks').waitFor();
  await page.evaluate(() => window.H5UI.actions.openSettings());
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await openGroup(page, 'info');
  await page.locator('#h5-sec-vpn').waitFor();
  await page.locator('#h5-vpn[aria-busy="false"]').waitFor();
  return { context, page };
}
const text = (page, selector) => page.locator(selector).textContent();
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

const SCENARIOS = {
  async 'the card: empty, then an address is saved; the card shows a hint and the counts, never the address'(browser) {
    const w = world();
    const { context, page } = await open(browser, w);
    assert.equal(await text(page, '#h5-sec-vpn-title'), 'VPN (Android app)');
    assert.match(await text(page, '#h5-sec-vpn'), /The T-Agent Android app uses this profile for its VPN\. The address is stored encrypted and shared with your linked devices\./);
    assert.equal(await page.locator('#h5-vpn-save').isDisabled(), true, 'nothing to save yet');
    assert.equal(await page.locator('#h5-vpn-update').isDisabled(), true);
    assert.equal(await page.locator('#h5-vpn-remove').isDisabled(), true);
    assert.equal(await page.locator('#h5-vpn-hours').inputValue(), '24');
    await page.locator('#h5-vpn-url').fill(SECRET_ADDRESS);
    await page.locator('#h5-vpn-hours').selectOption('12');
    await page.locator('#h5-vpn-save').click();
    await page.locator('#h5-vpn-status').waitFor();
    assert.deepEqual(w.bodies, [{ update_hours: 12, subscription_url: SECRET_ADDRESS }]);
    assert.match(await text(page, '#h5-vpn-status'), /Updated .* \u00b7 2 proxies \u00b7 2 groups/);
    assert.equal(await text(page, '#h5-vpn-feedback'), 'Subscription saved');
    assert.equal(await page.locator('#h5-vpn-url').inputValue(), '', 'the field is empty again: the address does not come back');
    assert.match(await text(page, '#h5-vpn-url-helper-text'), /Saved: https:\/\/sub\.example\.com\/\u20261234\. Type a new address to replace it\./);
    assert.equal(await page.locator('#h5-vpn-hours').inputValue(), '12');
    assert.equal(await text(page, '#h5-vpn-apps'), 'Apps: all apps (the choice is made in the Android app)');
    assert.ok(!(await page.locator('#h5-sec-vpn').textContent()).includes('SECRET-ADDRESS'), 'no secret on the card');
    assert.equal(await page.locator('#h5-vpn-save').isDisabled(), true, 'saved: nothing to save');
    assert.equal(await page.locator('#h5-vpn-update').isDisabled(), false);
    assert.equal(await noOverflow(page), true);
    if (SHOTS) { await page.locator('#h5-sec-vpn').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(SHOTS, 'vpn-412.png') }); }
    await context.close();
  },
  async 'only the interval changes: the address is not sent; a refused address shows the server message'(browser) {
    const w = world({ has: true, hint: 'https://sub.example.com/\u20261234', profile: GOOD_PROFILE });
    const { context, page } = await open(browser, w);
    await page.locator('#h5-vpn-hours').selectOption('0');
    await page.locator('#h5-vpn-save').click();
    await page.waitForFunction(() => /Subscription saved/.test((document.getElementById('h5-vpn-feedback') || {}).textContent || ''));
    assert.deepEqual(w.bodies, [{ update_hours: 0 }]);
    await page.locator('#h5-vpn-url').fill('example.com/no-scheme');
    await page.locator('#h5-vpn-save').click();
    await page.waitForFunction(() => /not a valid URL/.test((document.getElementById('h5-vpn-feedback') || {}).textContent || ''));
    assert.match(await text(page, '#h5-vpn-feedback'), /^Failed: The subscription address is not a valid URL$/);
    await context.close();
  },
  async 'Update now: the time moves; a failure shows the error under the last good counts; Remove asks first'(browser) {
    const w = world({ has: true, hint: 'https://sub.example.com/\u20261234', profile: GOOD_PROFILE });
    const { context, page } = await open(browser, w);
    await page.locator('#h5-vpn-update').click();
    await page.waitForFunction(() => /Profile updated/.test((document.getElementById('h5-vpn-feedback') || {}).textContent || ''));
    w.failUpdate = true;
    await page.locator('#h5-vpn-update').click();
    await page.waitForFunction(() => /could not be updated/.test((document.getElementById('h5-vpn-feedback') || {}).textContent || ''));
    const status = await text(page, '#h5-vpn-status');
    assert.match(status, /2 proxies/);
    assert.match(status, /Last update failed: The subscription address did not answer in time/);
    await page.locator('#h5-vpn-remove').click();
    await page.locator('#h5-confirm').waitFor();
    assert.equal(await page.locator('#h5-confirm-accept').textContent(), 'Remove');
    await page.locator('#h5-confirm-cancel').click();
    await page.locator('#h5-confirm').waitFor({ state: 'hidden' });
    assert.equal(w.has, true, 'cancelled: nothing removed');
    await page.locator('#h5-vpn-remove').click();
    await page.locator('#h5-confirm-accept').click();
    await page.waitForFunction(() => /Subscription removed/.test((document.getElementById('h5-vpn-feedback') || {}).textContent || ''));
    assert.equal(w.has, false);
    assert.deepEqual(w.bodies.at(-1), { subscription_url: '' });
    assert.equal(await page.locator('#h5-vpn-status').count(), 0, 'no status without a subscription');
    assert.equal(await page.locator('#h5-vpn-update').isDisabled(), true);
    await context.close();
  },
  async 'the profile address for another Clash app is shown once, with this page\'s address, and can be copied, made again and removed'(browser) {
    const w = world();
    const { context, page } = await open(browser, w);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN }).catch(() => {});
    assert.equal(await text(page, '#h5-vpn-address-make'), 'Make an address');
    await page.locator('#h5-vpn-address-make').click();
    await page.locator('#h5-vpn-address').waitFor();
    assert.equal(await page.locator('#h5-vpn-address').inputValue(), `${ORIGIN}/api/android-app/vpn-profile?token=${'a'.repeat(64)}`);
    assert.equal(await page.locator('#h5-vpn-address').getAttribute('readonly'), '');
    assert.match(await text(page, '#h5-vpn-feedback'), /Copy it now: it is not shown again\./);
    assert.equal(await text(page, '#h5-vpn-address-make'), 'Make a new address');
    await page.locator('#h5-vpn-copy').click();
    await page.waitForFunction(() => /Copied|Select the address/.test((document.getElementById('h5-vpn-feedback') || {}).textContent || ''));
    // Leaving and opening the group again: the address is gone for good, only the day is told.
    await page.evaluate(() => window.H5UI.actions.openSettings());
    await page.reload();
    await page.locator('#h5-open-tasks').waitFor();
    await page.evaluate(() => window.H5UI.actions.openSettings());
    await openGroup(page, 'info');
    await page.locator('#h5-sec-vpn').waitFor();
    await page.locator('#h5-vpn-address-made').waitFor();
    assert.equal(await page.locator('#h5-vpn-address').count(), 0);
    assert.ok(!(await page.locator('#h5-sec-vpn').textContent()).includes('a'.repeat(64)), 'the token is not shown again');
    await page.locator('#h5-vpn-address-remove').click();
    await page.waitForFunction(() => /The profile address was removed/.test((document.getElementById('h5-vpn-feedback') || {}).textContent || ''));
    assert.equal(w.token.has_token, false);
    await context.close();
  },
  async 'in the Android app the card is there too; in Chinese its texts are translated'(browser) {
    const w = world({ has: true, hint: 'https://sub.example.com/\u20261234', profile: GOOD_PROFILE });
    w.apps = { mode: 'allow', count: 3 };
    const { context, page } = await open(browser, w, { lang: 'zh', app: true });
    assert.match(await text(page, '#h5-vpn-apps'), /3/);
    assert.equal(await text(page, '#h5-sec-vpn-title'), 'VPN\uff08\u5b89\u5353\u5e94\u7528\uff09');
    assert.match(await text(page, '#h5-vpn-status'), /\u4e2a\u8282\u70b9/);
    assert.equal(await text(page, '#h5-vpn-save'), '\u4fdd\u5b58');
    await page.locator('#h5-vpn-url').fill('example.com/no-scheme');
    await page.locator('#h5-vpn-save').click();
    await page.waitForFunction(() => /\u4e0d\u662f\u6709\u6548\u7684\u7f51\u5740/.test((document.getElementById('h5-vpn-feedback') || {}).textContent || ''));
    await context.close();
  },
};

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    for (const [name, run] of Object.entries(SCENARIOS)) {
      await run(browser);
      console.log(`  ok: ${name}`);
    }
  } finally {
    await browser.close();
  }
  assert.deepEqual(pageErrors, [], 'no page errors');
  console.log('VPN card passed.');
})().catch(error => { console.error(error); process.exit(1); });
