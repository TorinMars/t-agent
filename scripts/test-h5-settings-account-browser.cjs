// Settings → Account and security as rows (scripts/h5-shell/AccountSecurityGroup.jsx; "Lists of things" in docs/design/settings-rows.md) in real Chromium
// with a stubbed server, on a computer (1440x900, a mouse) and a phone (390x844, touch), with a fixed clock. Checks: the four parts of a device's tab and
// their order; "Change…" (a destructive confirmation from external access, a dialog with the authenticator's code from local access only: a refused code
// keeps it open with the sentence, a good one sends the request); no contained button on the page; the unconfirmed device with "It was me" and "Sign out";
// three events first, "Show all <n> events" and "Load more"; a revoked token without a button; the times; "On this page"; the device select of a phone;
// 44px touch targets and no sideways scroll. It prints the height of the page's content.
// H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { settled } = require('./browser-test-wait.cjs');

const root = path.resolve(__dirname, '..');
const ORIGIN = 'https://h5.test'; // https: a secure context, where the browser can use passkeys
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const DEVICE = 'abcdef123456';
const NOW = new Date(2026, 11, 25, 12, 0, 0).getTime();
const M = 60000;
const H = 60 * M;
const D = 24 * H;
const at = (...parts) => new Date(...parts).getTime();

const DEVICES = () => [
  { id: DEVICE, name: 'Chrome on macOS', custom_name: null, first_seen: at(2026, 10, 15), last_seen: NOW - 2 * M, last_ip: '192.168.1.5', ips_seen_count: 1, confirmed: true, revoked_at: null, current: true, sessions: 1, loopback: false },
  { id: 'phone00000001', name: 'Safari on iPhone', custom_name: null, first_seen: at(2026, 11, 23), last_seen: NOW - 3 * H, last_ip: '192.168.1.22', ips_seen_count: 3, confirmed: false, revoked_at: null, current: false, sessions: 2, loopback: false },
  { id: 'old000000001', name: 'Firefox on Windows', custom_name: null, first_seen: at(2025, 8, 26), last_seen: at(2026, 11, 5), last_ip: '203.0.113.9', ips_seen_count: 1, confirmed: true, revoked_at: at(2026, 11, 6), current: false, sessions: 0, loopback: false },
];
const KINDS = ['login_ok', 'login_failed', 'new_device', 'new_ip', 'revoked', 'blocked'];
const events = count => Array.from({ length: count }, (_, i) => ({
  id: 1000 - i, at: i === 0 ? at(2026, 11, 25, 10, 38) : at(2026, 11, 24, 23, 58) - (i - 1) * H,
  device_id: i % 2 ? 'phone00000001' : DEVICE, device_name: i % 2 ? 'Safari on iPhone' : 'Chrome on macOS', ip: i % 2 ? '192.168.1.22' : '192.168.1.5', kind: KINDS[i % 6], detail: '',
}));
const PASSKEYS = () => [
  { id: 'pk1', name: 'iPhone', rp_id: 'h5.test', created_at: new Date(at(2026, 11, 21)).toISOString(), last_used_at: new Date(NOW - 31 * M).toISOString(), backed_up: false },
  { id: 'pk2', name: 'MacBook Pro Touch ID', rp_id: 'h5.test', created_at: new Date(at(2026, 9, 23)).toISOString(), last_used_at: new Date(NOW - 2 * D).toISOString(), backed_up: false },
];
const TOKENS = () => [
  { id: 1, name: 'laptop claude', created_at: new Date(at(2026, 11, 21)).toISOString(), last_used_at: new Date(NOW - 4 * M).toISOString(), revoked_at: null },
  { id: 2, name: 'old script on the build machine', created_at: new Date(at(2025, 9, 23)).toISOString(), last_used_at: null, revoked_at: new Date(at(2026, 9, 1)).toISOString() },
];
const LINKED = { devices: [
  { id: 2, name: 'K01', online: true, supported: true },
  { id: 3, name: 'Old Mac', online: true, supported: false },
  { id: 4, name: 'Away laptop', online: false, supported: null },
] };

async function openPage(browser, { touch, server, zh }) {
  const context = await browser.newContext({
    viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    ...(touch ? { isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148' } : {}),
    ...(SHOTS ? { deviceScaleFactor: touch ? 3 : 1 } : {}),
    locale: 'en-US',
  });
  const page = await context.newPage();
  await page.clock.setFixedTime(NOW);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(([id, lang]) => {
    try { localStorage.setItem('ta-device-id', id); if (lang) localStorage.setItem('ta-lang', lang); } catch { /* blocked storage */ }
    window.WebSocket = class { constructor(url) { this.url = url; this.readyState = 0; } send() {} close() { this.readyState = 3; } };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
  }, [DEVICE, zh ? 'zh' : '']);
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const p = url.pathname;
    const method = request.method();
    const body = request.postData() ? JSON.parse(request.postData()) : null;
    const json = (data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', p)) });
    if (method !== 'GET' && (p.startsWith('/api/') || p.startsWith('/auth/'))) server.requests.push({ method, path: p, body });
    if (p === '/auth/me') return json({ access_mode: server.mode, authenticator_bound: true, listen_host: '0.0.0.0' });
    if (p === '/auth/mode') return body.code === '000000' ? json({ error: 'AUTH_CODE_INVALID' }, 400) : json({ locked_out: true });
    if (p === '/auth/passkeys') return server.mode === 'remote' ? json({ passkeys: PASSKEYS(), usable: true, rp_id: 'h5.test' }) : json({ error: 'PASSKEY_NO_LOGIN' }, 409);
    if (p === '/api/access/devices') return json({ mode: server.mode, can_sign_out: true, current_device: DEVICE, alerts: { enabled: true }, ip_note: null, devices: server.devices });
    const one = p.match(/^\/api\/access\/devices\/([a-z0-9]+)\/(confirm|revoke)$/);
    if (one) {
      const device = server.devices.find(item => item.id === one[1]);
      if (one[2] === 'confirm') device.confirmed = true; else device.revoked_at = NOW;
      return json({ ok: true, device, sessions_ended: 2 });
    }
    if (p === '/api/access/events') {
      const before = Number(url.searchParams.get('before')) || Infinity;
      const list = server.events.filter(event => event.id < before);
      return json({ events: list.slice(0, 30), more: list.length > 30 });
    }
    if (p === '/api/access/settings') return json({ access_alerts: true });
    if (p === '/api/linked-answers') return json({ enabled: true });
    if (p === '/api/access/tcli-failures') return json({ count: 3, since: new Date(NOW - D).toISOString(), recent: [{ at: new Date(NOW - H).toISOString(), relay: 'oss', code: 'TCLI_AUTH_INVALID', task_id: '12', task_title: 'Reports', schedule_title: null }] });
    if (p === '/api/attention/tokens') return json({ tokens: TOKENS() });
    if (p === '/api/device-settings/devices') return json(LINKED);
    if (p.startsWith('/api/device-settings/')) return json({ error: 'DEVICE_SETTING_NOT_ALLOWED' }, 404);
    if (p === '/api/settings-sync') return json({ supported: true, scopes: { 'access-alerts': 'shared', 'linked-answers': 'shared', access: 'device', authenticator: 'device' }, keys: [], peers: [{ name: 'K01', online: true, supported: true, last_sync_at: new Date(NOW).toISOString(), last_error: null }] });
    if (p === '/api/system/version') return json({ instance_id: 'inst-home', engine_name: 'Home Mac', app_version: '2.356.0' });
    if (p === '/api/system/engine-name') return json({ name: 'Home Mac', default_name: 'home', custom: true });
    if (p === '/api/remote-servers') return json([]);
    if (p === '/api/tasks' && method === 'GET') return json([{ id: 1, title: 'Plan', status: 'doing' }]);
    if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (p === '/api/tasks/terminal-activity') return json({});
    if (/terminal-subagents$/.test(p)) return json({});
    if (p === '/api/tasks/1/terminals') return json([{ terminal_id: 'default', title: 'Terminal 1' }]);
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && (window.H5UI.get().taskList.tasks || []).length === 1, null, { timeout: 15000 });
  return { context, page, errors };
}

const wait = async (check, label, ms = 8000) => {
  const deadline = Date.now() + ms;
  while (!check()) { if (Date.now() > deadline) throw new Error(`timed out: ${label}`); await new Promise(resolve => setTimeout(resolve, 50)); }
};
const press = (touch, locator) => (touch ? locator.tap() : locator.click());

async function openAccount(page) {
  if (await page.evaluate(() => window.H5UI.get().settingsOpen)) {
    await page.evaluate(() => window.H5UI.actions.closeSettings());
    await page.waitForFunction(() => !document.querySelector('#h5-set-account-security') || !document.querySelector('#h5-set-account-security').checkVisibility());
  }
  await page.evaluate(() => window.H5UI.actions.openSettings('account-security'));
  await page.locator('#h5-set-account-security').waitFor({ state: 'visible' });
  await page.locator('#h5-settings-tabs-row').waitFor({ state: 'visible' });
  await settled(page);
}
async function deviceTab(page, touch, value) {
  if (await page.locator('#h5-settings-device').count()) await page.locator('#h5-settings-device').selectOption(value);
  else await page.locator(`#h5-settings-tab-${value}`).click();
  await page.waitForFunction(wanted => document.getElementById('h5-settings-tabs-row').dataset.tab === wanted, value);
  await settled(page);
}
const partTitles = page => page.locator('#h5-set-account-security h3[id^="h5-rows-"], #h5-set-account-security [id^="h5-sec-"] h3').evaluateAll(nodes => nodes.filter(node => node.checkVisibility()).map(node => node.textContent));
const loaded = async page => {
  await page.locator('#h5-access-devices .h5-access-device').first().waitFor({ state: 'visible' });
  await page.locator('#h5-passkeys .h5-passkey').first().waitFor({ state: 'visible' });
  await page.locator('#h5-attention-tokens .h5-attention-token').first().waitFor({ state: 'visible' });
  await page.locator('#h5-access-tcli-show').waitFor({ state: 'visible' });
  await page.locator('#h5-access-events .h5-access-event').first().waitFor({ state: 'visible' });
  await settled(page);
};
// The height of the page: what is above the scrolling box of the group and all it holds.
const contentHeight = page => page.evaluate(() => {
  let node = document.getElementById('h5-set-account-security');
  while (node && !(/(auto|scroll)/.test(getComputedStyle(node).overflowY) && node.clientHeight > 0)) node = node.parentElement;
  const group = document.getElementById('h5-set-account-security');
  if (!node) return Math.round(group.getBoundingClientRect().bottom);
  const inside = group.getBoundingClientRect().bottom - node.getBoundingClientRect().top + node.scrollTop;
  return Math.round(node.getBoundingClientRect().top + inside);
});
// A picture of the whole page: the window is made as tall as the content for it.
async function shoot(page, name, { whole = false } = {}) {
  if (!SHOTS) return;
  const size = page.viewportSize();
  if (whole) { await page.setViewportSize({ width: size.width, height: Math.max(size.height, await contentHeight(page) + 90) }); await settled(page); }
  await page.waitForTimeout(400); // a dialog's fade
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  if (whole) { await page.setViewportSize(size); await settled(page); }
}
async function assertTargets(page, label) {
  const small = await page.evaluate(() => [...document.querySelectorAll('#h5-set-account-security button, #h5-set-account-security a[href], #h5-set-account-security .h5-switch-row, #h5-settings-tabs-row .MuiInputBase-root')]
    .filter(el => el.checkVisibility() && el.getClientRects().length && !el.closest('.MuiSwitch-root'))
    .map(el => { const box = el.getBoundingClientRect(); return { id: el.id || el.className.slice(0, 60), w: Math.round(box.width), h: Math.round(box.height) }; })
    .filter(box => box.h < 44 || box.w < 44));
  assert.deepEqual(small, [], `touch targets of at least 44px (${label})`);
}
const noSideways = async (page, label) => assert.ok(await page.evaluate(() => {
  const group = document.getElementById('h5-set-account-security');
  const right = document.documentElement.clientWidth + 0.5;
  return document.documentElement.scrollWidth <= window.innerWidth && [...group.querySelectorAll('*')].every(el => !el.checkVisibility() || el.getBoundingClientRect().right <= right);
}), `no sideways scroll (${label})`);
const noContained = async (page, label) => assert.equal(await page.locator('#h5-set-account-security .MuiButton-contained:visible').count(), 0, `no contained button on the page (${label})`);

async function check(browser, { touch }) {
  const server = { mode: 'remote', devices: DEVICES(), events: events(14), requests: [] };
  const { context, page, errors } = await openPage(browser, { touch, server });
  const label = touch ? 'phone' : 'computer';
  await openAccount(page);
  await deviceTab(page, touch, 'local');
  await loaded(page);
  assert.deepEqual(await partTitles(page), ['Sign-in', 'Passkeys', 'Devices and sign-ins', 'Command line tokens'], 'the four parts in order');
  await noContained(page, label);
  await noSideways(page, label);
  if (!touch) {
    await page.locator('#h5-settings-index').first().waitFor({ state: 'visible' }).catch(() => {});
    const index = await page.locator('nav:has-text("On this page") a, nav:has-text("On this page") button').allTextContents();
    assert.deepEqual(index, ['Sign-in', 'Passkeys', 'Devices and sign-ins', 'Command line tokens'], '"On this page" lists the four parts');
  }

  // Times: how long ago within a week, then the day, with the year when it is not this one; an event is exact.
  assert.equal(await page.locator('.h5-passkey[data-passkey="pk1"] .h5-passkey-line').textContent(), 'Added Dec 21 · used 31 min ago');
  assert.equal(await page.locator('.h5-passkey[data-passkey="pk2"] .h5-passkey-line').textContent(), 'Added Oct 23 · used 2 days ago');
  assert.equal(await page.locator(`.h5-access-device[data-device="${DEVICE}"] .h5-access-line`).textContent(), 'Last seen 2 min ago · 192.168.1.5 · since Nov 15');
  assert.equal(await page.locator('.h5-access-device[data-device="old000000001"] .h5-access-line').textContent(), 'Last seen Dec 5 · 203.0.113.9 · since Sep 26, 2025');
  assert.equal(await page.locator('.h5-attention-token[data-id="1"] .h5-attention-token-line').textContent(), 'Created Dec 21 · last used 4 min ago');
  assert.equal(await page.locator('.h5-attention-token[data-id="2"] .h5-attention-token-line').textContent(), 'Created Oct 23, 2025 · never used');
  assert.equal(await page.locator('.h5-attention-token[data-id="1"] .h5-attention-token-revoke').count(), 1);
  assert.equal(await page.locator('.h5-attention-token[data-id="2"] button').count(), 0, 'a revoked token has no button');
  assert.equal(await page.locator('.h5-attention-token[data-id="2"] .h5-attention-token-revoked').textContent(), 'Revoked');

  // Three events at first, then all of them in place.
  const shown = () => page.locator('#h5-access-events .h5-access-event:visible').count();
  assert.equal(await shown(), 3);
  assert.deepEqual(await page.locator('#h5-access-events .h5-access-event:visible').evaluateAll(nodes => nodes.map(node => node.textContent.match(/^(Dec \d+, )?\d\d:\d\d/)[0])), ['10:38', 'Dec 24, 23:58', 'Dec 24, 22:58']);
  assert.equal(await page.locator('#h5-access-events-all').textContent(), 'Show all 14 events');
  if (touch) await assertTargets(page, 'closed');
  console.log(`${label} English: content height ${await contentHeight(page)}px`);
  await shoot(page, `${label}-en-device-top`);
  await shoot(page, `${label}-en-device-whole`, { whole: true });
  await press(touch, page.locator('#h5-access-events-all'));
  await page.locator('#h5-access-events-all').waitFor({ state: 'detached' });
  await settled(page);
  assert.equal(await shown(), 14);
  await noSideways(page, `${label}, events open`);
  await shoot(page, `${label}-en-events-open`, { whole: true });

  // The unconfirmed device: both answers on the row.
  const phone = page.locator('.h5-access-device[data-device="phone00000001"]');
  await press(touch, phone.locator('.h5-access-signout'));
  await page.locator('[id$="-confirm"][id^="h5-access"]').last().waitFor({ state: 'visible' });
  await press(touch, page.locator('.MuiDialog-root:visible [id$="-confirm"]'));
  await wait(() => server.requests.some(r => r.path === '/api/access/devices/phone00000001/revoke'), 'sign out');
  await page.locator('.MuiDialog-root').first().waitFor({ state: 'detached' }).catch(() => {});
  Object.assign(server.devices[1], { revoked_at: null, confirmed: false });
  await openAccount(page);
  await loaded(page);
  await press(touch, phone.locator('.h5-access-confirm'));
  await wait(() => server.requests.some(r => r.method === 'POST' && r.path === '/api/access/devices/phone00000001/confirm'), 'It was me');
  await page.locator('.h5-access-device.h5-access-unconfirmed').waitFor({ state: 'detached' });

  // "Change…" from external access: the destructive confirmation; Cancel sends nothing.
  await press(touch, page.locator('#h5-access-switch'));
  const dialog = page.locator('.MuiDialog-root:visible');
  await dialog.waitFor();
  assert.match(await dialog.textContent(), /Switch to local access only\?/);
  await press(touch, dialog.getByRole('button', { name: 'Cancel' }));
  await dialog.waitFor({ state: 'detached' });
  assert.equal(server.requests.filter(r => r.path === '/auth/mode').length, 0);

  // More events than one page: "Show more events", then "Load more".
  server.events = events(35);
  await openAccount(page);
  await loaded(page);
  assert.equal(await page.locator('#h5-access-events-all').textContent(), 'Show more events');
  await press(touch, page.locator('#h5-access-events-all'));
  await press(touch, page.locator('#h5-access-events-more'));
  await page.locator('#h5-access-events-more').waitFor({ state: 'detached' });
  assert.equal(await shown(), 35);

  // The Shared tab.
  await deviceTab(page, touch, 'shared');
  await page.locator('#h5-access-alerts').waitFor({ state: 'visible' });
  await page.locator('#h5-linked-answers').waitFor({ state: 'attached' });
  assert.deepEqual(await partTitles(page), ['Alerts and requests']);
  await noContained(page, `${label} shared`);
  await noSideways(page, `${label} shared`);
  if (touch) await assertTargets(page, 'shared');
  await shoot(page, `${label}-en-shared`);

  // The device tabs: a phone has a select, a computer has its row of tabs.
  if (touch) {
    assert.equal(await page.locator('#h5-settings-tabs-row [role="tab"]').count(), 0, 'no row of tabs');
    assert.equal(await page.locator('#h5-settings-tabs-row label').textContent(), 'Settings of');
    assert.deepEqual(await page.locator('#h5-settings-device option').evaluateAll(nodes => nodes.map(node => [node.value, node.textContent, node.disabled])), [
      ['shared', 'Shared', false], ['4', 'Away laptop · offline', true], ['local', 'Home Mac · this device', false], ['2', 'K01', false], ['3', 'Old Mac · update Old Mac first', true],
    ]);
    await deviceTab(page, touch, '2');
    await page.locator('#h5-access-remote').waitFor({ state: 'visible' });
  } else {
    assert.equal(await page.locator('#h5-settings-device').count(), 0);
    assert.equal(await page.locator('#h5-settings-tabs [role="tab"]').count(), 5);
  }

  // From local access only: a dialog with the authenticator's code. A refused code keeps it open; a good one sends the request.
  server.mode = 'local';
  await deviceTab(page, touch, 'local');
  await openAccount(page);
  await page.waitForFunction(() => /^Local access only:/.test(document.getElementById('h5-access-hint')?.textContent || ''));
  await press(touch, page.locator('#h5-access-switch'));
  const code = page.locator('#h5-access-code');
  await code.waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-access-code');
  assert.equal(await page.locator('#h5-access-mode-title').textContent(), 'Allow external access?');
  assert.equal(await code.getAttribute('autocomplete'), 'one-time-code');
  assert.ok(await page.locator('#h5-access-mode-switch').evaluate(node => node.classList.contains('MuiButton-contained')));
  await code.fill('00a00 0 0');
  assert.equal(await code.inputValue(), '000000', 'digits only');
  await code.press('Enter');
  await page.locator('#h5-access-mode-error').waitFor({ state: 'visible' });
  assert.match(await page.locator('#h5-access-mode-error').textContent(), /code/i);
  await shoot(page, `${label}-en-code-dialog`);
  await code.fill('123456');
  await press(touch, page.locator('#h5-access-mode-switch'));
  await wait(() => server.requests.filter(r => r.path === '/auth/mode').length === 2, 'the two requests');
  assert.deepEqual(server.requests.filter(r => r.path === '/auth/mode').map(r => r.body), [{ mode: 'remote', code: '000000' }, { mode: 'remote', code: '123456' }]);
  assert.deepEqual(errors, []);
  await context.close();

  // Chinese: the same page, for its height and pictures.
  const other = await openPage(browser, { touch, zh: true, server: { mode: 'remote', devices: DEVICES(), events: events(14), requests: [] } });
  await openAccount(other.page);
  await deviceTab(other.page, touch, 'local');
  await loaded(other.page);
  await noSideways(other.page, `${label} Chinese`);
  if (touch) await assertTargets(other.page, 'Chinese');
  console.log(`${label} Chinese: content height ${await contentHeight(other.page)}px`);
  await shoot(other.page, `${label}-zh-device-top`);
  await shoot(other.page, `${label}-zh-device-whole`, { whole: true });
  await press(touch, other.page.locator('#h5-access-events-all'));
  await settled(other.page);
  await shoot(other.page, `${label}-zh-events-open`, { whole: true });
  await deviceTab(other.page, touch, 'shared');
  await shoot(other.page, `${label}-zh-shared`);
  await deviceTab(other.page, touch, 'local');
  assert.deepEqual(other.errors, []);
  await other.context.close();
  console.log(`${label}: the parts, the times, the events, the answers, the access mode and the device tabs passed`);
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    for (const touch of [false, true]) await check(browser, { touch });
    console.log('Account and security as rows passed.');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
