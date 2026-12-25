// Settings → Engines as rows (scripts/h5-shell/Engines.jsx; "Engines" in docs/design/settings-rows.md) in real Chromium with a stubbed server, on a computer
// (1440x900, a mouse) and a phone (390x844, touch), in English and Chinese. Checks: "This device" and "Devices" come first and the plugins last; every device
// and every link is one row of "Devices" with its chips, dim line and note; each item of a row's menu opens what it should; the last two rows open the
// linking dialogs; "Company computer", "Show in task list" and "Get updates from" save, and a refusal goes back with the reason on the row; the tab of a
// device that cannot be reached shows one note and "Device details" only, in every group with tabs, and "Try again" brings the parts back; search targets
// and links to the old parts land on the new ones; 44px touch targets and no sideways scroll. The rest of the group is rows too: the three switches of
// "Access between your devices" and the log of runs, "Working directory" (a form row), the chat processes (a number field), Claude Code's states, the
// Shared tab's main engine and sync rows, and Connection details (the public address row and "One-way connections"). It prints the heights of this device's
// tab, the Shared tab and Connection details.
// H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { settled } = require('./browser-test-wait.cjs');
const { unmarked } = require('./browser-test-text.cjs');

const root = path.resolve(__dirname, '..');
const ORIGIN = 'https://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const NOW = new Date(2026, 11, 25, 12, 0, 0).getTime();
const stamp = minutes => new Date(NOW - minutes * 60000).toISOString().replace('T', ' ').slice(0, 19); // SQLite's UTC form

const makeWorld = () => ({
  requests: [], back: false, refuse: {}, tier: { local: false, 2: false }, hidden: [], source: 'auto',
  peerFs: true, exec: true, signIn: true, workDir: null, chatLimit: 4, address: '', tokens: [{ id: 't1', name: 'Phone', token_prefix: 'tae_ab', scopes: 'engine' }], main: 'me',
  claude: { pinned: '2.1.0', installed_version: '', source: 'managed', using: 'system', system_path: '/usr/local/bin/claude', state: 'idle', overridden: false, auto_update: true },
  runs: Array.from({ length: 5 }, (_, index) => ({ id: `r${index}`, kind: 'exec', direction: 'in', engine: 'K01', by: null, command: `make step-${index}`, cwd: '/home/me', status: 'exited', started_at: new Date(NOW - index * 60000).toISOString(), ms: 1200, code: 0 })),
  servers: [
    { id: 2, name: 'K01', instance_id: 'inst-k01', base_url: 'tunnel://l2', status: 'online', remote_version: '2.356.1', last_checked_at: stamp(3), last_error: null, can_rename: true, name_source: 'engine' },
    { id: 3, name: 'Old Mac', instance_id: 'inst-old', base_url: 'http://10.0.0.3:14002', status: 'online', remote_version: '2.80.0', last_checked_at: stamp(5), last_error: null },
    { id: 4, name: 'Away laptop', instance_id: 'inst-away', base_url: 'tunnel://l4', status: 'offline', remote_version: '2.300.0', last_checked_at: stamp(120), last_error: 'REMOTE_TIMEOUT', can_rename: true, name_source: 'engine' },
  ],
  links: [
    { id: 'l2', remote_server_id: 2, name: 'K01', peer_url: 'http://10.0.0.2:14002', role: 'initiator', online: true, state: 'online' },
    { id: 'l4', remote_server_id: 4, name: 'Away laptop', peer_url: 'http://10.0.0.4:14002', role: 'joiner', online: false, state: 'offline' },
    { id: 'l9', remote_server_id: null, name: 'Ended box', peer_url: 'http://10.0.0.9:14002', role: 'initiator', online: false, state: 'revoked' },
  ],
});
const devices = world => ({ devices: [
  { id: 2, name: 'K01', online: true, supported: true, company_computer: world.tier[2] },
  { id: 3, name: 'Old Mac', online: true, supported: false, company_computer: null },
  { id: 4, name: 'Away laptop', online: world.back, supported: true, company_computer: true },
] });

async function openPage(browser, { touch, zh, world }) {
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
  await page.addInitScript(lang => {
    try { if (lang) localStorage.setItem('ta-lang', lang); localStorage.setItem('t-agent.settings-tab', 'local'); } catch { /* blocked storage */ }
    window.WebSocket = class { constructor(url) { this.url = url; this.readyState = 0; } send() {} close() { this.readyState = 3; } };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
  }, zh ? 'zh' : '');
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const p = new URL(request.url()).pathname;
    const method = request.method();
    const body = request.postData() ? JSON.parse(request.postData()) : null;
    const json = (data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', p)) });
    if (method !== 'GET') world.requests.push({ method, path: p, body });
    const linked = p.match(/^\/api\/device-settings\/(\d+)\/(.*)$/);
    if (linked && linked[1] === '4' && !world.back) return json({ error: 'REMOTE_OFFLINE' }, 502);
    const rest = linked ? `/api/${linked[2]}` : p;
    const target = linked ? linked[1] : 'local';
    if (rest === '/api/device-tier') {
      if (method === 'PUT') {
        if (world.refuse.tier) return json({ error: 'The flag could not be saved' }, 500);
        world.tier[target] = body.company_computer;
      }
      return json({ company_computer: Boolean(world.tier[target]) });
    }
    if (p === '/api/device-settings/devices') return json(devices(world));
    if (rest === '/api/system/update-source' || rest === '/system/update-source') {
      if (method === 'PUT') world.source = body.source;
      return json({ setting: world.source, source: world.source === 'main' ? 'main' : 'github', note: null, error: null, engine_name: 'Home' });
    }
    if (rest === '/api/system/update-background') return json({ supported: true, enabled: true });
    if (p === '/api/system/update-status') return json({ status: 'current', local_version: '2.356.1', remote_version: '2.356.1' });
    if (p === '/api/system/version') return json({ app_version: '2.356.1', engine_name: 'Home Mac', boot_id: 'b1', restart: { supported: true, reason: null } });
    if (p === '/api/system/engine-name') return json({ name: 'Home Mac', default_name: 'home', custom: true });
    if (p === '/api/remote-servers') return json(world.servers);
    const check = p.match(/^\/api\/remote-servers\/(\d+)\/check$/);
    if (check) {
      const server = world.servers.find(item => item.id === Number(check[1]));
      if (server.id === 4 && !world.back) return json({ error: 'REMOTE_TIMEOUT', server }, 502);
      Object.assign(server, { status: 'online', last_error: null });
      return json(server);
    }
    if (/^\/api\/remote-servers\/\d+\/update-status$/.test(p)) return json({ status: 'available', local_version: '2.356.1', remote_version: '2.357.0' });
    if (/^\/api\/remote-servers\/\d+\/check-update$/.test(p)) return json({ status: 'current', local_version: '2.356.1', remote_version: '2.356.1', install_type: 'git' });
    if (p === '/api/service-links') return json({ supported: true, links: world.links });
    if (p === '/api/service-links/code') return json({ code: '123456', expires_in_seconds: 600 }, 201);
    if (p === '/api/sign-in-handover/peers') return json({ instance_id: 'me', name: 'Home Mac', accepting: true, peers: [{ instance_id: 'inst-k01', name: 'K01', online: true, supported: true, accepting: true, addresses: ['http://10.0.0.2:14002'] }] });
    if (p === '/api/task-list/hidden-devices') {
      if (method === 'PUT') {
        if (world.refuse.hidden) return json({ error: 'LAST_DEVICE_VISIBLE' }, 409);
        world.hidden = body.hidden;
      }
      return json({ hidden: world.hidden });
    }
    const flag = (key, field) => {
      if (method === 'PUT') { if (world.refuse[key]) return json({ error: 'INTERNAL_ERROR' }, 500); world[key] = body[field]; }
      return json({ [field]: world[key] });
    };
    if (rest === '/api/peer-fs/settings') return flag('peerFs', 'enabled');
    if (rest === '/api/engine-exec/settings') return flag('exec', 'enabled');
    if (rest === '/api/engine-exec/recent') return json({ runs: world.runs });
    if (rest === '/api/sign-in-handover/settings') return flag('signIn', 'accept');
    if (rest === '/auth/settings') { world.workDir = body.work_dir; return json({ ok: true }); }
    if (rest === '/auth/me') return json({ work_dir: world.workDir, effective_work_dir: world.workDir || '/home/me/tasks', access_mode: 'remote', authenticator_bound: true, listen_host: '0.0.0.0' });
    if (rest === '/api/claude-chat-settings') {
      if (method === 'PUT') { if (world.refuse.chat) return json({ error: 'INTERNAL_ERROR' }, 500); world.chatLimit = body.max_live; }
      return json({ max_live: world.chatLimit });
    }
    if (rest === '/api/claude-code/install') { world.claude = { ...world.claude, state: 'installing' }; return json(world.claude, 202); }
    if (rest === '/api/claude-code') {
      if (method === 'PUT') { if (world.refuse.claude) return json({ error: 'INTERNAL_ERROR' }, 500); world.claude = { ...world.claude, ...body }; }
      return json(world.claude);
    }
    if (rest === '/api/plugin-market/status') return json({ plugins: [] });
    if (rest === '/api/public-address/settings') {
      if (method === 'PUT') world.address = body.address;
      return json({ address: world.address });
    }
    if (p === '/api/remote-tokens') return json(world.tokens);
    if (p === '/api/remote-tokens/pairing') return json({ code: 'ABCD-1234' }, 201);
    if (p === '/api/main-engine') {
      const name = world.main === 'me' ? 'Home Mac' : 'K01';
      if (method === 'PUT') world.main = body.instance_id;
      return json({ main: { instance_id: world.main, name: world.main === 'me' ? 'Home Mac' : 'K01', self: world.main === 'me', online: true, linked: true, supported: true }, candidates: [{ instance_id: 'me', name: 'Home Mac', self: true, online: true, supported: true }, { instance_id: 'inst-k01', name: 'K01', online: true, supported: true }] });
    }
    if (p === '/api/settings-sync/now') return world.refuse.sync ? json({ error: 'REMOTE_TIMEOUT' }, 502) : json({ ok: true });
    if (p === '/api/settings-sync') return json({ supported: true, scopes: { 'task-list-devices': 'shared' }, keys: [], peers: [
      { name: 'K01', online: true, supported: true, last_sync_at: new Date(NOW - 120000).toISOString(), last_error: null },
      { name: 'Away laptop', online: false, supported: true, last_sync_at: new Date(NOW - 7200000).toISOString(), last_error: 'REMOTE_TIMEOUT' },
    ] });
    if (p === '/api/tasks' && method === 'GET') return json([{ id: 1, title: 'Plan', status: 'doing' }]);
    if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (/terminal-activity$|terminal-subagents$/.test(p)) return json({});
    if (/\/terminals$/.test(p)) return json([{ terminal_id: 'default', title: 'Terminal 1' }]);
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && (window.H5UI.get().taskList.tasks || []).length >= 1, null, { timeout: 15000 });
  return { context, page, errors };
}

const press = (touch, locator) => (touch ? locator.tap() : locator.click());
async function openGroup(page, id) {
  if (await page.evaluate(() => window.H5UI.get().settingsOpen)) {
    await page.evaluate(() => window.H5UI.actions.closeSettings());
    await page.waitForFunction(() => !window.H5UI.get().settingsOpen);
    await settled(page);
  }
  await page.evaluate(group => window.H5UI.actions.openSettings(group), id);
  await page.waitForFunction(group => { const node = document.getElementById(`h5-set-${group.split(':')[0]}`); return !group.match(/engines|account|connection/) || (node && !node.hidden); }, id);
  await page.locator('#h5-settings-tabs-row').waitFor({ state: 'visible' });
  await settled(page);
}
async function deviceTab(page, value) {
  if (await page.locator('#h5-settings-device').count()) await page.locator('#h5-settings-device').selectOption(value);
  else await page.locator(`#h5-settings-tab-${value}`).click();
  await page.waitForFunction(wanted => document.getElementById('h5-settings-tabs-row').dataset.tab === wanted, value);
  await settled(page);
}
const loaded = async page => {
  await page.locator('.h5-engine-row[data-engine="4"]').waitFor();
  await page.locator('#h5-link-generate').waitFor();
  await page.locator('#h5-info-company').waitFor();
  await page.locator('#h5-update-source-choice').waitFor();
  await page.locator('#h5-info-version-line', { hasText: '·' }).waitFor();
  await settled(page);
};
const shownParts = page => page.evaluate(() => [...document.getElementById('h5-set-engines').children].filter(el => !el.hidden && el.tagName !== 'HEADER' && !el.classList.contains('h5-group-tabs') && el.getBoundingClientRect().height > 0).map(el => el.id).filter(Boolean));
const contentHeight = (page, id) => page.evaluate(groupId => {
  const group = document.getElementById(groupId);
  let node = group;
  while (node && !(/(auto|scroll)/.test(getComputedStyle(node).overflowY) && node.clientHeight > 0)) node = node.parentElement;
  if (!node) return Math.round(group.getBoundingClientRect().bottom);
  return Math.round(node.getBoundingClientRect().top + group.getBoundingClientRect().bottom - node.getBoundingClientRect().top + node.scrollTop);
}, id);
async function shoot(page, name, { whole = false, group = 'h5-set-engines' } = {}) {
  if (!SHOTS) return;
  const size = page.viewportSize();
  if (whole) { await page.setViewportSize({ width: size.width, height: Math.max(size.height, Math.ceil((await contentHeight(page, group) + 90) / 0.88)) }); await settled(page); }
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  if (whole) { await page.setViewportSize(size); await settled(page); }
}
async function assertTargets(page, label) {
  const small = await page.evaluate(() => [...document.querySelectorAll('#h5-sec-device-info button, #h5-sec-link button, #h5-sec-device-info .h5-switch-row, #h5-settings-tab-retry, .h5-engine-menu [role="menuitem"], #h5-rows-device-access button, #h5-rows-device-access .h5-switch-row, #h5-rows-device-sessions button, #h5-rows-device-sessions .h5-row-control .MuiInputBase-root, #h5-sec-claude-code button, #h5-sec-claude-code .h5-switch-row, #h5-rows-shared-settings button, #h5-rows-shared-settings [role="combobox"], #h5-rows-web-address button, #h5-sec-advanced button')]
    .filter(el => el.checkVisibility() && el.getClientRects().length && !el.closest('.MuiSwitch-root'))
    .map(el => { const box = el.getBoundingClientRect(); return { id: el.id || el.className.slice(0, 60), w: Math.round(box.width), h: Math.round(box.height) }; })
    .filter(box => box.h < 44 || box.w < 44));
  assert.deepEqual(small, [], `touch targets of at least 44px (${label})`);
}
const noSideways = async (page, label, groupId = 'h5-set-engines') => assert.ok(await page.evaluate(id => {
  const group = document.getElementById(id);
  const right = document.documentElement.clientWidth + 0.5;
  return document.documentElement.scrollWidth <= window.innerWidth && [...group.querySelectorAll('*')].every(el => !el.checkVisibility() || el.getBoundingClientRect().right <= right);
}, groupId), `no sideways scroll (${label})`);

const row = (page, engine) => page.locator(`#h5-engine-list .h5-engine-row[data-engine="${engine}"]`);
const chips = (page, engine) => row(page, engine).locator('.h5-engine-status, .h5-link-status, .h5-engine-company-pill, .h5-engine-older').allTextContents();
const meta = (page, engine) => row(page, engine).locator('.h5-engine-meta').textContent();
async function menuItems(page, touch, engine) {
  await press(touch, row(page, engine).locator('.h5-engine-more'));
  const menu = page.locator(`#h5-engine-menu-${engine} [role="menuitem"]`);
  await menu.first().waitFor();
  await settled(page);
  const texts = await menu.allTextContents();
  if (touch) await assertTargets(page, `menu ${engine}`);
  await page.keyboard.press('Escape');
  await menu.first().waitFor({ state: 'detached' });
  return texts;
}
async function runMenu(page, touch, engine, action) {
  await press(touch, row(page, engine).locator('.h5-engine-more'));
  await press(touch, page.locator(`#h5-engine-menu-${engine} .${action}`));
}
async function closeDialog(page, touch, button, dialog) {
  await settled(page);
  await press(touch, page.locator(button));
  await page.locator(`${dialog} [role="dialog"]`).waitFor({ state: 'hidden' });
}

// "Access between your devices", "Sessions" and "Claude Code" of this device's tab, then the Shared tab and Connection details.
async function rows(page, touch, world, label) {
  // Each switch is saved when it is switched; a refusal goes back with the reason on the row.
  for (const [input, key, sec] of [['h5-peer-fs-enabled', 'peerFs', 'peer-fs'], ['h5-engine-exec-enabled', 'exec', 'engine-exec'], ['h5-sign-in-accept', 'signIn', 'sign-in']]) {
    const rowOf = page.locator(`#h5-sec-${sec} .h5-switch-row`);
    await page.waitForFunction(id => !document.getElementById(id).disabled, input);
    await press(touch, rowOf);
    await page.waitForFunction(id => !document.getElementById(id).checked && !document.getElementById(id).disabled, input);
    assert.equal(world[key], false, `${key} saved (${label})`);
    world.refuse[key] = true;
    await press(touch, rowOf);
    await page.locator(`#h5-sec-${sec} .h5-row-error`, { hasText: 'Something went wrong' }).waitFor();
    await page.waitForFunction(id => !document.getElementById(id).checked && !document.getElementById(id).disabled, input);
    world.refuse[key] = false;
    await press(touch, rowOf);
    await page.waitForFunction(id => document.getElementById(id).checked, input);
    assert.equal(await rowOf.locator('.h5-setting-hint').count(), 1, `one dim line (${sec})`);
  }
  // The log: three runs, then the rest in place.
  const runs = () => page.locator('.h5-engine-exec-run:visible').count();
  assert.equal(await runs(), 3);
  await press(touch, page.locator('#h5-engine-exec-all'));
  await page.waitForFunction(() => [...document.querySelectorAll('.h5-engine-exec-run')].filter(el => el.checkVisibility()).length === 5);
  await shoot(page, `${label}-en-log-open`, { whole: true });

  // Working directory: the folder in effect on the row, the form echoes it, an unsaved edit is marked, clearing restores the default.
  const workdir = page.locator('#h5-sec-workdir .h5-row-line');
  assert.equal(await page.locator('#h5-workdir-current').textContent(), '/home/me/tasks');
  await press(touch, workdir);
  await page.locator('#h5-workdir').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-workdir').inputValue(), '/home/me/tasks');
  await shoot(page, `${label}-en-form-open`, { whole: true });
  await page.locator('#h5-workdir').fill('/data/work');
  await press(touch, workdir);
  await page.locator('#h5-sec-workdir .h5-row-state', { hasText: 'Not saved' }).waitFor();
  await press(touch, workdir);
  await press(touch, page.locator('#h5-workdir-save'));
  await page.locator('#h5-workdir-current', { hasText: '/data/work' }).waitFor();
  assert.equal(world.workDir, '/data/work');
  await page.locator('#h5-workdir').fill('');
  await press(touch, page.locator('#h5-workdir-save'));
  await page.locator('#h5-workdir-current', { hasText: '/home/me/tasks' }).waitFor();
  assert.equal(world.workDir, null);
  await press(touch, workdir);

  // Chat processes: saved on leaving the field and on Enter; a bad or refused value goes back with the reason.
  const limit = page.locator('#h5-claude-chat-limit');
  await limit.fill('6');
  await limit.blur();
  await page.locator('#h5-claude-chat-limit-saved', { hasText: 'Saved' }).waitFor();
  assert.equal(world.chatLimit, 6);
  await limit.fill('8');
  await limit.press('Enter');
  await page.waitForFunction(() => document.getElementById('h5-claude-chat-limit').value === '8' && !document.getElementById('h5-claude-chat-limit').disabled);
  assert.equal(world.chatLimit, 8);
  await limit.fill('99');
  await limit.press('Enter');
  await page.locator('#h5-claude-chat-limit-feedback', { hasText: 'Enter a whole number from 1 to 32.' }).waitFor();
  assert.equal(await limit.inputValue(), '8');
  world.refuse.chat = true;
  await limit.fill('5');
  await limit.press('Enter');
  await page.locator('#h5-claude-chat-limit-feedback', { hasText: 'Something went wrong' }).waitFor();
  assert.equal(await limit.inputValue(), '8');
  world.refuse.chat = false;

  // Claude Code: not installed, installing, installed, an update, a failure; the switches.
  const chip = page.locator('#h5-claude-code-chip');
  const install = page.locator('#h5-claude-code-install');
  assert.equal(await chip.textContent(), 'Using the claude of this computer');
  assert.equal(await page.locator('#h5-claude-code-versions').textContent(), 'Installed: \u2013 \u00b7 Pinned: 2.1.0');
  assert.equal(await page.locator('#h5-claude-code-system').textContent(), 'On this computer: /usr/local/bin/claude');
  assert.equal(await install.textContent(), 'Install');
  await press(touch, install);
  await page.locator('#h5-claude-code-chip', { hasText: 'Installing\u2026' }).waitFor();
  assert.equal(await install.isDisabled(), true);
  world.claude = { ...world.claude, state: 'idle', installed_version: '2.0.0', using: 'managed' };
  await page.locator('#h5-claude-code-chip', { hasText: 'Using T-Agent\u2019s copy' }).waitFor({ timeout: 8000 });
  assert.equal(await install.textContent(), 'Update');
  world.claude = { ...world.claude, state: 'installing' };
  await press(touch, install);
  world.claude = { ...world.claude, state: 'failed', error: 'Claude Code could not be installed: offline' };
  await page.locator('#h5-claude-code-error', { hasText: 'offline' }).waitFor({ timeout: 8000 });
  assert.equal(await chip.textContent(), 'Install failed');
  for (const [input, field, off] of [['h5-claude-code-managed', 'source', 'system'], ['h5-claude-code-auto', 'auto_update', false]]) {
    const rowOf = page.locator('#h5-claude-code .h5-switch-row', { has: page.locator(`#${input}`) });
    await press(touch, rowOf);
    await page.waitForFunction(id => !document.getElementById(id).checked && !document.getElementById(id).disabled, input);
    assert.equal(world.claude[field], off);
    world.refuse.claude = true;
    await press(touch, rowOf);
    await page.locator(`#${input}-error`, { hasText: 'Something went wrong' }).waitFor();
    assert.equal(await page.locator(`#${input}`).isChecked(), false, 'the switch goes back');
    world.refuse.claude = false;
  }
  await noSideways(page, label);
  if (touch) await assertTargets(page, `rows ${label}`);
  assert.equal(await page.locator('#h5-set-engines .MuiButton-contained').count(), 0, 'no contained button on the page');

  // The Shared tab: the main engine and the state of the copying.
  await deviceTab(page, 'shared');
  await page.locator('#h5-main-engine-current .h5-main-engine-name').waitFor();
  assert.deepEqual(await shownParts(page), ['h5-rows-shared-settings']);
  assert.equal(await page.locator('#h5-settings-sync-state').textContent(), '1 device is behind');
  assert.deepEqual(await page.locator('.h5-settings-sync-peer').allInnerTexts(), ['Away laptop \u00b7 Offline \u00b7 Synced 2 h ago \u00b7 That device did not answer in time. Try again.']);
  assert.doesNotMatch(await page.locator('#h5-set-engines').innerText(), /REMOTE_/);
  console.log(`${label}: the Shared tab is ${await contentHeight(page, 'h5-set-engines')}px high`);
  await shoot(page, `${label}-en-shared`, { whole: true });
  world.refuse.sync = true;
  await press(touch, page.locator('#h5-settings-sync-now'));
  await page.locator('#h5-settings-sync-error', { hasText: 'did not answer in time' }).waitFor();
  world.refuse.sync = false;
  await press(touch, page.locator('#h5-settings-sync-now'));
  await page.locator('#h5-settings-sync-feedback', { hasText: 'Synced' }).waitFor();
  await press(touch, page.locator('#h5-main-engine-select'));
  await press(touch, page.locator('.h5-main-engine-option[data-value="inst-k01"]'));
  await press(touch, page.locator('#h5-confirm-accept'));
  await page.locator('#h5-main-engine-current .h5-main-engine-name', { hasText: 'K01' }).waitFor();
  assert.equal(world.main, 'inst-k01');
  await press(touch, page.locator('#h5-main-engine-select'));
  await press(touch, page.locator('.h5-main-engine-option[data-value="me"]'));
  await press(touch, page.locator('#h5-confirm-accept'));
  await page.locator('#h5-main-engine-current .h5-main-engine-name', { hasText: 'Home Mac' }).waitFor();
  await noSideways(page, `shared ${label}`);
  if (touch) await assertTargets(page, `shared ${label}`);

  // Connection details: the public address row, then "One-way connections".
  await openGroup(page, 'connection-details');
  await deviceTab(page, 'local');
  await page.locator('.h5-token-row').waitFor();
  assert.equal(await page.locator('#h5-public-address-current').textContent(), 'Not set');
  console.log(`${label}: Connection details is ${await contentHeight(page, 'h5-set-connection-details')}px high`);
  await shoot(page, `${label}-en-connection`, { whole: true, group: 'h5-set-connection-details' });
  await press(touch, page.locator('#h5-sec-public-address .h5-row-line'));
  await page.locator('#h5-public-address-input').fill('https://t01.example.com');
  await press(touch, page.locator('#h5-public-address-save'));
  await page.locator('#h5-public-address-current', { hasText: 'https://t01.example.com' }).waitFor();
  await shoot(page, `${label}-en-address-open`, { whole: true, group: 'h5-set-connection-details' });
  assert.equal(await page.locator('#h5-sec-advanced-title').textContent(), 'One-way connections');
  await press(touch, page.locator('#h5-engine-connect-open'));
  await page.locator('#h5-engine-connect [role="dialog"]').waitFor();
  await closeDialog(page, touch, '#h5-engine-connect-cancel', '#h5-engine-connect');
  await press(touch, page.locator('#h5-token-create'));
  await page.locator('#h5-token-code', { hasText: 'ABCD-1234' }).waitFor();
  assert.equal(await page.locator('.h5-token-row .h5-token-revoke').textContent(), 'Revoke');
  assert.equal(await page.locator('#h5-set-connection-details .MuiButton-contained').count(), 0, 'no contained button');
  await noSideways(page, `connection ${label}`, 'h5-set-connection-details');
  if (touch) await assertTargets(page, `connection ${label}`);
  await openGroup(page, 'engines');
}

async function check(browser, { touch }) {
  const world = makeWorld();
  const { context, page, errors } = await openPage(browser, { touch, world });
  const label = touch ? 'phone' : 'computer';
  await openGroup(page, 'engines');
  await deviceTab(page, 'local');
  await loaded(page);
  assert.deepEqual(await shownParts(page), ['h5-sec-device-info', 'h5-sec-link', 'h5-rows-device-access', 'h5-rows-device-sessions', 'h5-sec-claude-code', 'h5-sec-device-plugins'], `the parts in order (${label})`);
  console.log(`${label}: this device's tab is ${await contentHeight(page, 'h5-set-engines')}px high; "This device" and "Devices" take ${await page.evaluate(() => ['h5-sec-device-info', 'h5-sec-link'].reduce((sum, id) => sum + Math.round(document.getElementById(id).getBoundingClientRect().height), 0))}px`);
  assert.equal(await page.locator('#h5-sec-device-info-title').textContent(), 'This device');
  assert.equal(await page.locator('#h5-sec-engine-name-title').textContent(), 'Devices');
  await noSideways(page, label);
  if (touch) await assertTargets(page, label);
  assert.equal(await page.locator('#h5-sec-device-info .MuiButton-contained, #h5-sec-link .MuiButton-contained').count(), 0, 'no contained button');

  const widths = await page.evaluate(() => [...document.querySelectorAll('#h5-sec-link .h5-row, #h5-sec-device-info .h5-row')].filter(el => el.checkVisibility()).map(el => { const card = el.closest('.MuiPaper-root'); return { id: el.dataset.engine || el.id || el.className.slice(0, 40), by: Math.round(card.getBoundingClientRect().right - el.getBoundingClientRect().right), cls: el.parentElement.className.slice(0, 60) }; }).filter(item => item.by > 1));
  assert.deepEqual(widths, [], `rows fill their surface (${label})`);
  // Every device and every link exactly once, by name.
  assert.deepEqual(await page.locator('#h5-engine-list .h5-engine-name').allTextContents(), ['Away laptop', 'Ended box', 'Home Mac', 'K01', 'Old Mac']);
  assert.deepEqual(await page.locator('#h5-engine-list [data-link]').evaluateAll(nodes => nodes.map(node => node.dataset.link).sort()), ['l2', 'l4', 'l9']);
  assert.deepEqual(await chips(page, 2), ['Online']);
  assert.deepEqual(await chips(page, 3), ['Online', 'Older version']);
  assert.deepEqual(await chips(page, 4), ['Offline', 'Company computer', 'Older version']);
  assert.deepEqual(await chips(page, 'link-l9'), ['Revoked']);
  assert.equal(await meta(page, 2), 'http://10.0.0.2:14002 · v2.356.1 · linked, the code was made here');
  assert.equal(await meta(page, 3), 'http://10.0.0.3:14002 · v2.80.0 · one-way connection');
  assert.equal(await meta(page, 4), 'http://10.0.0.4:14002 · v2.300.0 · linked, joined with a code');
  assert.equal(await meta(page, 'link-l9'), 'http://10.0.0.9:14002 · linked, the code was made here');
  assert.equal(await meta(page, 'local'), 'v2.356.1');
  assert.equal(await row(page, 4).locator('.h5-engine-error').textContent(), 'Connection timed out');
  assert.equal(await row(page, 'link-l9').locator('.h5-link-revoked').textContent(), 'The other service ended this link.');
  assert.equal(await row(page, 2).locator('.h5-engine-sign-in').textContent(), 'Sign in on K01 too');

  // The menus, and what their items open.
  assert.deepEqual(await menuItems(page, touch, 'local'), ['Rename']);
  assert.deepEqual(await menuItems(page, touch, 2), ['Rename', 'Test connection', 'Check for updates', 'Unlink']);
  assert.deepEqual(await menuItems(page, touch, 3), ['Test connection', 'Check for updates', 'Edit connection', 'Remove connection']);
  assert.deepEqual(await menuItems(page, touch, 'link-l9'), ['Remove']);
  await press(touch, row(page, 2).locator('.h5-engine-more'));
  await shoot(page, `${label}-en-menu`);
  await page.keyboard.press('Escape');
  await page.locator('#h5-engine-menu-2 [role="menuitem"]').first().waitFor({ state: 'detached' });
  await runMenu(page, touch, 2, 'h5-engine-rename');
  await page.locator('#h5-engine-rename [role="dialog"]').waitFor();
  await closeDialog(page, touch, '#h5-engine-rename-cancel', '#h5-engine-rename');
  await runMenu(page, touch, 2, 'h5-engine-check');
  await row(page, 2).locator('.h5-thing-note', { hasText: 'Connected' }).waitFor();
  await runMenu(page, touch, 2, 'h5-engine-update');
  await page.locator('#h5-engine-update [role="dialog"]').waitFor();
  await closeDialog(page, touch, '#h5-engine-update-close', '#h5-engine-update');
  await runMenu(page, touch, 3, 'h5-engine-edit');
  await page.locator('#h5-engine-edit [role="dialog"]').waitFor();
  await closeDialog(page, touch, '#h5-engine-edit-cancel', '#h5-engine-edit');
  await runMenu(page, touch, 2, 'h5-engine-remove');
  await page.locator('#h5-link-unlink [role="dialog"]').waitFor();
  await closeDialog(page, touch, '#h5-link-unlink-cancel', '#h5-link-unlink');
  await runMenu(page, touch, 'link-l9', 'h5-engine-remove');
  await page.locator('#h5-link-unlink [role="dialog"]', { hasText: 'already ended this link' }).waitFor();
  await closeDialog(page, touch, '#h5-link-unlink-cancel', '#h5-link-unlink');
  await press(touch, page.locator('#h5-link-generate'));
  await page.locator('#h5-link-code').waitFor();
  await closeDialog(page, touch, '#h5-link-code-close', '#h5-link-code-dialog');
  await press(touch, page.locator('#h5-link-join'));
  await page.locator('#h5-link-url').waitFor();
  await closeDialog(page, touch, '#h5-link-join-cancel', '#h5-link-join-dialog');

  // "Company computer": saved when chosen; a refusal goes back with the reason on the row.
  const company = page.locator('#h5-info-company');
  world.refuse.tier = true;
  await press(touch, page.locator('#h5-sec-device-info .h5-engine-company'));
  await page.locator('#h5-info-company-feedback', { hasText: 'The flag could not be saved' }).waitFor();
  await page.waitForFunction(() => !document.getElementById('h5-info-company').checked);
  world.refuse.tier = false;
  await press(touch, page.locator('#h5-sec-device-info .h5-engine-company'));
  await page.waitForFunction(() => document.querySelector('.h5-info-device .h5-engine-company-pill'));
  assert.equal(await company.isChecked(), true);
  assert.equal(world.tier.local, true);
  // "Show in task list", on the same part.
  const shown = page.locator('#h5-info-shown');
  assert.equal(await shown.getAttribute('aria-label'), 'Show Home Mac in task list');
  assert.equal(await page.locator('#h5-sec-task-list-devices-title').textContent(), 'Show in task list');
  world.refuse.hidden = true;
  await press(touch, page.locator('.h5-shown-device'));
  await page.locator('#h5-info-shown-feedback', { hasText: 'At least one device must stay visible' }).waitFor();
  await page.waitForFunction(() => document.getElementById('h5-info-shown').checked);
  world.refuse.hidden = false;
  await press(touch, page.locator('.h5-shown-device'));
  await page.waitForFunction(() => !document.getElementById('h5-info-shown').checked);
  assert.deepEqual(world.hidden, ['local']);
  // "Get updates from" is saved when it is chosen.
  await press(touch, page.locator('#h5-update-source-choice'));
  await press(touch, page.locator('li[data-value="github"]'));
  await page.locator('#h5-update-source-choice-helper-text', { hasText: 'Updates come from GitHub.' }).waitFor();
  assert.equal(world.source, 'github');
  assert.equal(await page.locator('#h5-info-version-line').textContent(), 'v2.356.1 · Up to date');
  assert.equal(await page.locator('#h5-restart').textContent(), 'Restart…');
  await shoot(page, `${label}-en-local-whole`, { whole: true });

  await rows(page, touch, world, label);

  // Links and search results into the old parts land on the new ones.
  for (const [target, anchor] of [['service-links', 'h5-sec-link'], ['engine-name', 'h5-sec-engine-name'], ['info', 'h5-sec-device-info'], ['task-list-devices', 'h5-sec-task-list-devices'],
    ['peer-fs', 'h5-sec-peer-fs'], ['engine-exec', 'h5-sec-engine-exec'], ['claude-chat-limit', 'h5-sec-claude-chat-limit'], ['workdir', 'h5-sec-workdir'], ['claude-code', 'h5-sec-claude-code'],
    ['main-engine', 'h5-sec-main-engine'], ['public-address', 'h5-sec-public-address'], ['connect', 'h5-sec-connect'], ['remote', 'h5-sec-remote'], ['advanced', 'h5-sec-advanced']]) {
    await openGroup(page, target);
    await page.waitForFunction(id => { const node = document.getElementById(id); if (!node) return false; const box = node.getBoundingClientRect(); return box.height > 0 && box.top >= 0 && box.top < window.innerHeight; }, anchor);
  }

  await deviceTab(page, 'local');
  // The tab of a device that cannot be reached: one note and "Device details", in every group with tabs.
  await openGroup(page, 'engines');
  await deviceTab(page, '4');
  await page.locator('#h5-settings-tab-retry').waitFor();
  const note = 'Away laptop is offline. Its settings can be read and saved again once it is back online.';
  const nothingFailed = async group => {
    await settled(page);
    const text = await page.locator(`#h5-set-${group}`).innerText();
    assert.doesNotMatch(text, /Failed|Loading|REMOTE_/, `nothing failed or loads (${group}, ${label})`);
    assert.equal(text.split(note).length - 1, 1, `one note (${group})`);
  };
  assert.deepEqual(await shownParts(page), ['h5-sec-device-info']);
  assert.equal(await page.locator('#h5-sec-device-info-title').textContent(), 'Device details');
  assert.equal(await page.locator('.h5-info-device .h5-info-status').textContent(), 'Offline');
  assert.equal(await page.locator('.h5-info-error').textContent(), 'Connection timed out');
  assert.match(await page.locator('.h5-info-meta').textContent(), /^http:\/\/10\.0\.0\.4:14002 · v2\.300\.0 · Last checked 2 h ago$/);
  assert.equal(await page.locator('#h5-info-company, #h5-info-version-line, #h5-update-source-choice').count(), 0);
  await nothingFailed('engines');
  if (touch) await assertTargets(page, 'offline');
  await noSideways(page, 'offline');
  await shoot(page, `${label}-en-offline`);
  for (const group of ['account-security', 'connection-details']) {
    await openGroup(page, group);
    assert.equal(await page.locator(`#h5-set-${group} :is(.h5-setting-part, .h5-setting-section):visible`).count(), 0, `no part (${group})`);
    await nothingFailed(group);
  }
  await openGroup(page, 'engines');
  await press(touch, page.locator('#h5-settings-tab-retry')); // still away
  await page.waitForFunction(() => !document.getElementById('h5-settings-tab-retry').disabled);
  assert.deepEqual(await shownParts(page), ['h5-sec-device-info']);
  world.back = true;
  await press(touch, page.locator('#h5-settings-tab-retry'));
  await page.locator('#h5-sec-workdir').waitFor();
  await page.locator('#h5-info-company').waitFor();
  assert.equal(await page.locator('#h5-settings-tab-retry').count(), 0);
  await page.locator('.h5-info-device .h5-info-status', { hasText: 'Online' }).waitFor();
  assert.equal(await page.locator('#h5-link-remote').innerText(), 'Open Away laptop’s own page to change this');
  assert.equal(await page.locator('#h5-engine-list').count(), 0);
  assert.equal(await page.locator('#h5-restart').count(), 0, 'restart is for this machine only');
  await openGroup(page, 'connection-details');
  await page.locator('#h5-devices-advanced-remote').waitFor();
  assert.equal(await page.locator('#h5-engine-connect-open, #h5-token-create').count(), 0, 'the one-way controls are for the device’s own page');
  await openGroup(page, 'engines');
  await page.locator('#h5-info-version-line', { hasText: 'Update available v2.357.0' }).waitFor();
  assert.deepEqual(errors, []);
  await context.close();
}

async function chinese(browser, { touch }) {
  const world = makeWorld();
  const { context, page, errors } = await openPage(browser, { touch, world, zh: true });
  const label = touch ? 'phone' : 'computer';
  await openGroup(page, 'engines');
  await deviceTab(page, 'local');
  await loaded(page);
  assert.equal(await page.locator('#h5-sec-engine-name-title').textContent(), '\u8bbe\u5907');
  assert.equal(unmarked(await meta(page, 3)), 'http://10.0.0.3:14002 · v2.80.0 · \u5355\u5411\u8fde\u63a5');
  await noSideways(page, `Chinese ${label}`);
  if (touch) await assertTargets(page, `Chinese ${label}`);
  await shoot(page, `${label}-zh-local-whole`, { whole: true });
  await press(touch, page.locator('#h5-sec-workdir .h5-row-line'));
  await press(touch, page.locator('#h5-engine-exec-all'));
  await settled(page);
  await shoot(page, `${label}-zh-form-and-log`, { whole: true });
  await deviceTab(page, 'shared');
  await page.locator('#h5-main-engine-current .h5-main-engine-name').waitFor();
  await noSideways(page, `Chinese shared ${label}`);
  await shoot(page, `${label}-zh-shared`, { whole: true });
  await openGroup(page, 'connection-details');
  await deviceTab(page, 'local');
  await page.locator('.h5-token-row').waitFor();
  await noSideways(page, `Chinese connection ${label}`, 'h5-set-connection-details');
  await shoot(page, `${label}-zh-connection`, { whole: true, group: 'h5-set-connection-details' });
  await openGroup(page, 'engines');
  await deviceTab(page, 'local');
  await press(touch, row(page, 2).locator('.h5-engine-more'));
  await page.locator('#h5-engine-menu-2 [role="menuitem"]').first().waitFor();
  await shoot(page, `${label}-zh-menu`);
  await page.keyboard.press('Escape');
  await page.locator('#h5-engine-menu-2 [role="menuitem"]').first().waitFor({ state: 'detached' });
  await deviceTab(page, '4');
  await page.locator('#h5-settings-tab-retry').waitFor();
  await shoot(page, `${label}-zh-offline`);
  assert.deepEqual(errors, []);
  await context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    for (const touch of [false, true]) { await check(browser, { touch }); await chinese(browser, { touch }); }
    console.log('h5 settings engines: ok');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
