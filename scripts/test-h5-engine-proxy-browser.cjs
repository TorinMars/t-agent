// The Engine proxy app on the page (scripts/h5-shell/EngineProxy.jsx, EngineProxyApp.jsx, engine-proxy-model.mjs; "Engine proxy" in docs/design/apps-and-navigation.md) in real
// Chromium with the engine stubbed by routes (`GET` and `PUT /api/vpn/engine-core`, `GET /api/apps`) and the page's clock faked (Playwright `page.clock`), so the polls are seen
// without waiting.
// 1440x900 (pointer): the app opens as a dialog; the exact text of every state (off, starting with its spinner, ready with the port, each error of a failed start, no profile,
// unsupported, an engine without the route); the switch sends { proxy_enabled: true } and the page then shows "Starting…"; the switch of a state with no profile and of an engine
// without a proxy is disabled; an error of the PUT is a notice and the switch keeps what the engine says; the explanation lines; the page asks again every 5 s while the proxy is
// starting and every 30 s otherwise, nothing while the page is hidden and at once when it is shown; the page of the app in Settings holds the same switch.
// 390x844 touch: the dialog is full screen, the switch row is at least 44px high, nothing scrolls sideways, and a tap on the row sends the PUT.
// The subscriptions (step A of "Several subscriptions" in docs/design/android-vpn.md): the select "Subscription for this engine" lists the names of GET /api/vpn/subscriptions and
// sends { proxy_subscription }; a deleted choice is a disabled option and the line says so; the dialog "Manage subscriptions" lists the rows with a masked hint and never an address,
// adds (POST), edits (PUT: the address stays empty to keep it), deletes only after a confirmation (DELETE), cannot delete the default, and shows the server's refusal in the form.
// SHOTS=<folder> saves screenshots.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { closesWithExit } = require('./h5-exit-helper.cjs');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const { settled } = require('./browser-test-wait.cjs');

const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const T01_ID = '6c1d1c1e-0000-4000-8000-0000000000a1';
const START = new Date(2026, 11, 12, 10, 0, 0).getTime();
const SECOND = 1000;
const SHOTS = process.env.SHOTS || '';
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const proxy = (state, extra = {}) => ({
  available: true, enabled: ['starting', 'ready', 'failed'].includes(state), state, port: state === 'ready' ? 41080 : null, error: null, since: state === 'off' ? null : '2026-12-12T09:59:00.000Z', profile: state !== 'no_profile', ...extra,
});
// The twin status the route answered before the proxy existed, with `proxy` beside it.
const twin = world => ({ supported: true, state: 'running', ...(world.noProxyField ? {} : { proxy: world.proxy }) });

async function open(browser, world, viewport) {
  const context = await browser.newContext(viewport);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() { this.readyState = 3; } };
    window.WebSocket.OPEN = 1;
    // The page's visibility, switched by the test.
    window.__visible = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__visible });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__visible !== 'visible' });
  });
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const method = request.method();
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname === '/api/vpn/engine-core') {
      world.calls.push({ method, body: request.postData() ? JSON.parse(request.postData()) : null });
      if (world.missingRoute) return json(route, { error: 'not mocked' }, 404);
      if (method === 'PUT') {
        const body = JSON.parse(request.postData());
        if (world.putError) return json(route, { error: world.putError }, 500);
        if (body.proxy_subscription) {
          const item = world.subs.find(entry => entry.id === body.proxy_subscription);
          world.proxy = { ...world.proxy, subscription: { id: body.proxy_subscription, name: item ? item.name : null, proxies: item ? item.proxies : 0, groups: 2 }, twin_paused: body.proxy_subscription !== 'default' };
        } else if (body.proxy_mode) {
          if (world.inUse && !body.force) return json(route, { error: 'SYSTEM_PROXY_IN_USE', message: 'Another network proxy is set' }, 409);
          world.proxy = { ...world.proxy, mode: body.proxy_mode };
        } else world.proxy = { ...(body.proxy_enabled ? proxy('starting') : proxy('off')), ...(world.proxy.mode ? { mode: world.proxy.mode, system_proxy: world.proxy.system_proxy, tun: world.proxy.tun } : {}) };
      }
      return json(route, twin(world));
    }
    if (pathname.startsWith('/api/vpn/subscriptions')) {
      if (!world.subs) { world.subs = SUBS(); world.subCalls = []; }
      const body = request.postData() ? JSON.parse(request.postData()) : null;
      const id = pathname.split('/')[4] || null;
      world.subCalls.push({ method, path: pathname, body });
      const view = item => ({ id: item.id, name: item.name, default: item.id === 'default', has_url: true, hint: item.hint, update_hours: 1, profile: { updated_at: item.id === 'new1' ? null : 1000, proxies: item.proxies, groups: 2, error: item.error || null } });
      const list = () => ({ subscriptions: world.subs.map(view), max: 20 });
      if (world.subError && method !== 'GET') return json(route, { error: world.subError, message: 'Enter a name for the subscription' }, 400);
      if (method === 'GET') return json(route, list());
      if (method === 'POST' && !id) { world.subs.push({ id: 'new1', name: body.name, hint: 'https://new.example.test/…9999', proxies: 0 }); return json(route, view(world.subs.at(-1))); }
      if (method === 'POST') return json(route, view(world.subs.find(item => item.id === id.split('/')[0])));
      if (method === 'PUT') { const item = world.subs.find(entry => entry.id === id); if (body.name) item.name = body.name; return json(route, view(item)); }
      if (method === 'DELETE') { world.subs = world.subs.filter(item => item.id !== id); return json(route, list()); }
    }
    if (pathname === '/api/apps') {
      return json(route, {
        platform: 'web',
        apps: [{ id: 'engine-proxy', title: 'Engine proxy', summary: 'Send this engine’s traffic and its terminals through a proxy', icon: 'desktop', kind: 'app', platforms: ['web'], default: 'off', on: true, can_disable: true, pinnable: true, pinned: false }],
        pins: { order: [], bar: null, rail: [], max_bar: 1, max_rail: 3 },
      });
    }
    if (pathname === '/api/system/version') return json(route, { app_version: '2.262.0', boot_id: 'b1', engine_name: 'T01', instance_id: T01_ID });
    if (pathname === '/api/remote-servers') return json(route, []);
    if (pathname === '/api/task-order') return json(route, { order: [], updated_at: 1 });
    if (pathname === '/api/task-list/hidden-devices') return json(route, { hidden: [] });
    if (pathname === '/api/tasks') return json(route, [{ id: 1, title: 'SELF-TAGENT', status: 'doing', archived_at: null }]);
    if (pathname === '/api/task-groups') return json(route, [{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (pathname === '/api/tasks/terminal-activity') return json(route, {});
    if (pathname.endsWith('/terminal-activity') || pathname.endsWith('/terminal-subagents')) return json(route, {});
    if (/\/terminals$/.test(pathname)) return json(route, []);
    return json(route, { error: 'not mocked' }, 404);
  });
  await page.clock.install({ time: START }); // time runs normally from START; the polls are jumped over with fastForward
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && typeof window.H5UI.actions.openEngineProxy === 'function', null, { timeout: 15000 });
  return { context, page, errors };
}

const gets = world => world.calls.filter(call => call.method === 'GET').length;
const puts = world => world.calls.filter(call => call.method === 'PUT');
const waitGets = (world, count) => waitUntil(() => gets(world) >= count, `${count} GETs of the status (have ${gets(world)})`);
async function waitUntil(check, what) {
  const until = Date.now() + 5000;
  while (!check() && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 25));
  assert.ok(check(), `waited for ${what}`);
}
const setVisible = (page, value) => page.evaluate(state => { window.__visible = state; document.dispatchEvent(new Event('visibilitychange')); }, value);
// Opens the app and waits for the status it read (the dialog draws "Loading…" until then).
async function openApp(page) {
  await page.evaluate(() => window.H5UI.actions.openEngineProxy());
  await page.locator('#h5-engine-proxy-page').waitFor();
  await page.waitForFunction(() => document.getElementById('h5-engine-proxy-status').dataset.state !== 'loading');
}
async function closeApp(page) {
  await page.evaluate(() => window.H5UI.actions.closeEngineProxy());
  await page.locator('#h5-engine-proxy-page').waitFor({ state: 'detached' });
}
const statusText = page => page.locator('#h5-engine-proxy-status').innerText();
// The final state of the line: wait for its text, then read it (the first draw may still say the old state).
const waitStatus = async (page, text) => {
  await page.waitForFunction(wanted => document.getElementById('h5-engine-proxy-status').innerText.trim() === wanted, text);
  assert.equal((await statusText(page)).trim(), text);
};
const switchState = page => page.locator('#h5-engine-proxy').evaluate(node => ({ checked: node.checked, disabled: node.disabled }));

const TEXTS = {
  label: 'Use the proxy for this engine and its terminals',
  about: 'The engine’s own requests and the programs it starts use this proxy. Terminals that are already open keep their old settings; new terminals use it. Programs that ignore proxy settings are not covered. A terminal\u2019s own startup file (such as .zshrc) that sets proxy variables takes priority in that terminal.',
  profile: 'It uses the subscription chosen above and runs only on this computer (127.0.0.1).',
};
const OTHER_TEXTS = {
  env: 'This computer already uses a proxy (environment variables). While this is on, T-Agent and new terminals use the engine proxy instead; the other proxy is not changed.',
  local_app: 'This computer already uses a proxy (a proxy app). While this is on, T-Agent and new terminals use the engine proxy instead; the other proxy is not changed.',
  system: 'This computer already uses a proxy (the system proxy). While this is on, T-Agent and new terminals use the engine proxy instead; the other proxy is not changed.',
};
const ERROR_TEXTS = {
  PROXY_UNSUPPORTED: 'This computer is not supported',
  PROXY_DOWNLOAD_FAILED: 'Could not download the proxy program',
  PROXY_START_FAILED: 'Could not start the proxy',
  PROXY_PORT_BUSY: 'The port is in use',
};

const SUBS = () => [
  { id: 'default', name: 'Default', hint: 'https://default.example.test/…1111', proxies: 12 },
  { id: 'work1', name: 'Work rules', hint: 'https://work.example.test/…2222', proxies: 7 },
  { id: 'bad1', name: 'Broken', hint: 'https://broken.example.test/…3333', proxies: 0, error: 'The subscription address could not be reached' },
];

async function computer(browser) {
  const world = { proxy: proxy('off'), calls: [], putError: null, subs: SUBS(), subCalls: [] };
  const { context, page, errors } = await open(browser, world, { viewport: { width: 1440, height: 900 } });
  await openApp(page);
  await settled(page);

  // The frame: the name of the app, the switch row and the two lines of text.
  assert.equal((await page.locator('.h5-app-sheet-title').innerText()).trim(), 'Engine proxy');
  assert.equal((await page.locator('#h5-engine-proxy-row .h5-switch-label').innerText()).trim(), TEXTS.label);
  assert.equal((await page.locator('#h5-engine-proxy-about').innerText()).trim(), TEXTS.about);
  assert.equal((await page.locator('#h5-engine-proxy-profile').innerText()).trim(), TEXTS.profile);
  assert.equal(await page.locator('#h5-engine-proxy-row').evaluate(node => node.tagName), 'LABEL', 'the whole row is the switch');
  assert.equal(gets(world), 1, 'one GET when the app opens');

  // Off: nothing under the switch, the switch is free and off.
  assert.equal((await statusText(page)).trim(), '');
  assert.deepEqual(await switchState(page), { checked: false, disabled: false });
  assert.equal(await page.locator('.h5-engine-proxy-spinner').count(), 0);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'engine-proxy-1440-off.png') });

  // The switch sends { proxy_enabled: true }, and the page then shows the answer: starting, with the small spinner.
  await page.locator('#h5-engine-proxy').click();
  await waitUntil(() => puts(world).length === 1, 'the PUT');
  assert.deepEqual(puts(world)[0].body, { proxy_enabled: true });
  await waitStatus(page, 'Starting…');
  assert.equal(await page.locator('.h5-engine-proxy-spinner').count(), 1, 'the spinner beside Starting…');
  assert.deepEqual(await switchState(page), { checked: true, disabled: false });
  assert.equal(await page.locator('#h5-engine-proxy-status').getAttribute('data-state'), 'starting');

  // Starting is read again after 5 s: the engine is ready now.
  const beforeReady = gets(world);
  world.proxy = proxy('ready');
  await page.clock.fastForward(5 * SECOND);
  await waitStatus(page, 'Running on 127.0.0.1:41080');
  assert.equal(gets(world), beforeReady + 1, 'one GET after the 5 s of starting');
  assert.equal(await page.locator('.h5-engine-proxy-spinner').count(), 0);
  assert.deepEqual(await switchState(page), { checked: true, disabled: false });
  await settled(page);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'engine-proxy-1440-ready.png') });

  // Any other state is read every 30 s: 29 s ask nothing, the 30th does.
  const idle = gets(world);
  await page.clock.fastForward(29 * SECOND);
  assert.equal(gets(world), idle, 'no read before the 30 s');
  world.proxy = proxy('ready', { port: 41081 });
  await page.clock.fastForward(1 * SECOND);
  await waitStatus(page, 'Running on 127.0.0.1:41081');
  assert.equal(gets(world), idle + 1);

  // Hidden: nothing is asked while the page is hidden, and the status is read at once when it is shown again.
  await setVisible(page, 'hidden');
  const hiddenAt = gets(world);
  await page.clock.fastForward(120 * SECOND);
  assert.equal(gets(world), hiddenAt, 'nothing asked while the page is hidden');
  world.proxy = proxy('ready', { port: 41082 });
  await setVisible(page, 'visible');
  await waitStatus(page, 'Running on 127.0.0.1:41082');
  assert.equal(gets(world), hiddenAt + 1, 'one read when the page is shown');

  // Switching it off sends { proxy_enabled: false } and the line goes.
  await page.locator('#h5-engine-proxy').click();
  await waitUntil(() => puts(world).length === 2, 'the second PUT');
  assert.deepEqual(puts(world)[1].body, { proxy_enabled: false });
  await waitStatus(page, '');
  assert.deepEqual(await switchState(page), { checked: false, disabled: false });

  // Every error of a failed start has its own line, drawn in the error colour; the switch stays on so it can be turned off.
  for (const [error, text] of Object.entries(ERROR_TEXTS)) {
    world.proxy = proxy('failed', { error });
    await closeApp(page);
    await openApp(page);
    await waitStatus(page, text);
    assert.deepEqual(await switchState(page), { checked: true, disabled: false }, error);
    assert.equal(await page.locator('.h5-engine-proxy-status-text').evaluate(node => getComputedStyle(node).color !== getComputedStyle(document.body).color), true, `${error}: the error colour`);
  }
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'engine-proxy-1440-failed.png') });

  // No profile: the line names the Android app, and the switch cannot be used.
  world.proxy = proxy('no_profile');
  await closeApp(page);
  await openApp(page);
  await waitStatus(page, 'Set up your VPN profile in the Android app first: the proxy uses it.');
  assert.deepEqual(await switchState(page), { checked: false, disabled: true });
  const before = world.calls.length;
  await page.locator('#h5-engine-proxy-row').click({ force: true });
  assert.equal(world.calls.length, before, 'a disabled switch sends nothing');

  // Unsupported, not available, and an engine that has no proxy in its answer or no route at all: the same line, the switch disabled.
  for (const [what, set] of [
    ['state unsupported', () => { world.proxy = proxy('unsupported', { available: false }); }],
    ['available false', () => { world.proxy = proxy('off', { available: false }); }],
    ['no proxy in the answer', () => { world.noProxyField = true; }],
    ['no route', () => { world.noProxyField = false; world.missingRoute = true; }],
  ]) {
    set();
    await closeApp(page);
    await openApp(page);
    await waitStatus(page, 'Not available on this engine.');
    assert.deepEqual(await switchState(page), { checked: false, disabled: true }, what);
  }
  world.missingRoute = false;

  // A failed PUT is a notice, and the switch shows what the engine says (still off).
  world.proxy = proxy('off');
  await closeApp(page);
  await openApp(page);
  assert.deepEqual(await switchState(page), { checked: false, disabled: false });
  await page.evaluate(() => window.H5UI.clearNotices && window.H5UI.clearNotices());
  world.putError = 'The engine is busy';
  await page.locator('#h5-engine-proxy').click();
  await page.getByText('Could not change the proxy: The engine is busy').first().waitFor();
  await waitUntil(() => puts(world).length === 3, 'the third PUT');
  assert.deepEqual(puts(world)[2].body, { proxy_enabled: true });
  await page.waitForFunction(() => !document.getElementById('h5-engine-proxy').disabled);
  assert.deepEqual(await switchState(page), { checked: false, disabled: false }, 'the switch follows the engine, not the click');
  assert.equal((await statusText(page)).trim(), '');
  world.putError = null;

  // Another proxy of the computer (`proxy.other`): one more line of secondary text for each kind; none when the field is null or missing (an older engine); never in the other states' way.
  assert.equal(await page.locator('#h5-engine-proxy-other').count(), 0, 'no line while the field is missing');
  for (const [kind, text] of Object.entries(OTHER_TEXTS)) {
    world.proxy = proxy('off', { other: kind });
    await closeApp(page);
    await openApp(page);
    await page.locator('#h5-engine-proxy-other').waitFor();
    assert.equal((await page.locator('#h5-engine-proxy-other').innerText()).trim(), text, kind);
    assert.equal(await page.locator('#h5-engine-proxy-profile + #h5-engine-proxy-other').count(), 1, `${kind}: under the explanatory text`);
  }
  world.proxy = proxy('ready', { other: 'system' });
  await closeApp(page);
  await openApp(page);
  await waitStatus(page, 'Running on 127.0.0.1:41080');
  assert.equal((await page.locator('#h5-engine-proxy-other').innerText()).trim(), OTHER_TEXTS.system, 'the line stays while it runs');
  world.proxy = proxy('off', { other: null });
  await closeApp(page);
  await openApp(page);
  assert.equal(await page.locator('#h5-engine-proxy-other').count(), 0, 'no line when the field is null');
  if (SHOTS) {
    world.proxy = proxy('off', { other: 'local_app' });
    await closeApp(page);
    await openApp(page);
    await page.locator('#h5-engine-proxy-other').waitFor();
    await settled(page);
    await page.screenshot({ path: path.join(SHOTS, 'engine-proxy-1440-other.png') });
  }

  // The three modes (macOS main engine): the choice shows only when the engine sends the parts; a change sends { proxy_mode }; another network proxy asks first and sends { force: true }.
  assert.equal(await page.locator('#h5-engine-proxy-modes').count(), 0, 'an engine without the parts shows no choice');
  world.proxy = proxy('ready', { mode: 'process', system_proxy: { state: 'off', error: null }, tun: { state: 'off', error: null } });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.locator('#h5-engine-proxy-modes').waitFor();
  assert.deepEqual(await page.locator('#h5-engine-proxy-modes [data-mode]').evaluateAll(nodes => nodes.map(node => node.dataset.mode)), ['process', 'system', 'tun']);
  assert.equal(await page.locator('#h5-engine-proxy-tun-warning').count(), 0);
  const putsBefore = puts(world).length;
  await page.locator('#h5-engine-proxy-modes [data-mode="tun"] input').click();
  await waitUntil(() => puts(world).length === putsBefore + 1, 'the PUT of the mode');
  assert.deepEqual(puts(world).at(-1).body, { proxy_mode: 'tun' });
  await page.locator('#h5-engine-proxy-tun-warning').waitFor();
  assert.match(await page.locator('#h5-engine-proxy-tun-warning').innerText(), /administrator password/);
  world.inUse = true;
  world.proxy = { ...world.proxy, mode: 'process' };
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForFunction(() => document.querySelector('#h5-engine-proxy-modes [data-mode="process"] input').checked);
  await page.locator('#h5-engine-proxy-modes [data-mode="system"] input').click();
  await page.getByRole('button', { name: 'Replace' }).click();
  await waitUntil(() => puts(world).some(call => call.body && call.body.force === true), 'the request sent again with force');
  assert.deepEqual(puts(world).at(-1).body, { proxy_mode: 'system', force: true });
  world.inUse = false;
  world.proxy = proxy('off');

  // The subscription of this engine: a select with the names, the default first; a choice sends { proxy_subscription }; the phone's parts pause while another one is used.
  world.proxy = proxy('ready');
  await closeApp(page);
  await openApp(page);
  const select = page.locator('#h5-engine-proxy-subscription');
  await select.waitFor();
  await page.waitForFunction(() => document.querySelectorAll('#h5-engine-proxy-subscription option').length === 3);
  assert.deepEqual(await select.locator('option').allInnerTexts(), ['Default', 'Work rules', 'Broken']);
  assert.equal(await select.inputValue(), 'default');
  assert.equal(await page.locator('#h5-engine-proxy-paused').count(), 0);
  await select.selectOption('work1');
  await waitUntil(() => puts(world).some(call => call.body && call.body.proxy_subscription === 'work1'), 'the PUT of the subscription');
  assert.deepEqual(puts(world).at(-1).body, { proxy_subscription: 'work1' });
  await page.locator('#h5-engine-proxy-paused').waitFor();
  assert.equal(await select.inputValue(), 'work1');
  // A deleted choice: a disabled option that names it, the error line, never another subscription selected.
  world.subs = world.subs.filter(item => item.id !== 'work1');
  world.proxy = proxy('no_profile', { enabled: true, error: 'PROXY_SUBSCRIPTION_MISSING', subscription: { id: 'work1', name: null, proxies: 0, groups: 0 } });
  await closeApp(page);
  await openApp(page);
  await waitStatus(page, 'The subscription this engine uses was deleted. Choose another one.');
  assert.equal(await page.locator('#h5-engine-proxy-subscription').inputValue(), 'work1');
  assert.deepEqual(await page.locator('#h5-engine-proxy-subscription option').allInnerTexts(), ['Default', 'Broken', 'A deleted subscription']);
  assert.equal(await page.locator('#h5-engine-proxy-subscription option[value="work1"]').evaluate(node => node.disabled), true);
  world.subs = SUBS();
  world.proxy = proxy('ready');

  // Manage subscriptions: the rows, with a hint, the count or the error; no address anywhere.
  await closeApp(page);
  await openApp(page);
  await page.locator('#h5-engine-proxy-subscriptions-manage').click();
  await page.locator('#h5-subscriptions-dialog').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.h5-subscription-row').length === 3);
  assert.deepEqual(await page.locator('.h5-subscription-name').allInnerTexts(), ['Default', 'Work rules', 'Broken']);
  assert.deepEqual(await page.locator('.h5-subscription-detail').allInnerTexts(), ['https://default.example.test/…1111 \u00B7 12 nodes', 'https://work.example.test/…2222 \u00B7 7 nodes', 'https://broken.example.test/…3333 \u00B7 The subscription address could not be reached']);
  assert.equal(await page.locator('.h5-subscription-row[data-id="default"] .h5-subscription-delete').count(), 0, 'the default cannot be deleted');
  assert.equal(await page.locator('.h5-subscription-row[data-id="work1"] .h5-subscription-delete').count(), 1);
  assert.doesNotMatch(await page.locator('#h5-subscriptions-dialog').innerText(), /token=|https:\/\/[^ ]*\/[^…]/);
  if (SHOTS) { await page.clock.fastForward(500); await settled(page); await page.screenshot({ path: path.join(SHOTS, 'engine-proxy-1440-subscriptions.png') }); }

  // Add: the form needs a name and an address; a refusal of the server is shown in the form and keeps it open; then the list is read again.
  await page.locator('#h5-subscription-add').click();
  await page.locator('#h5-subscription-form').waitFor();
  assert.equal(await page.locator('#h5-subscription-save').isDisabled(), true, 'empty form');
  await page.locator('#h5-subscription-name').fill('Laptop');
  await page.locator('#h5-subscription-url').fill('https://new.example.test/sub?token=9999');
  world.subError = 'VPN_SUBSCRIPTION_NAME_INVALID';
  await page.locator('#h5-subscription-save').click();
  await page.locator('#h5-subscription-error').waitFor();
  assert.equal((await page.locator('#h5-subscription-error').innerText()).trim(), 'Enter a name for the subscription');
  world.subError = null;
  await page.locator('#h5-subscription-save').click();
  await page.locator('#h5-subscription-form').waitFor({ state: 'detached' });
  assert.deepEqual(world.subCalls.filter(call => call.method === 'POST').at(-1).body, { name: 'Laptop', url: 'https://new.example.test/sub?token=9999' });
  await page.waitForFunction(() => document.querySelectorAll('.h5-subscription-row').length === 4);
  // Edit: the name is prefilled, the address is empty (it is kept), only what changed is sent.
  await page.locator('.h5-subscription-row[data-id="work1"] .h5-subscription-edit').click();
  await page.locator('#h5-subscription-form').waitFor();
  assert.equal(await page.locator('#h5-subscription-name').inputValue(), 'Work rules');
  assert.equal(await page.locator('#h5-subscription-url').inputValue(), '');
  assert.match(await page.locator('#h5-subscription-url-helper-text').innerText(), /https:\/\/work\.example\.test\/…2222/);
  await page.locator('#h5-subscription-name').fill('Office');
  await page.locator('#h5-subscription-save').click();
  await page.locator('#h5-subscription-form').waitFor({ state: 'detached' });
  assert.deepEqual(world.subCalls.filter(call => call.method === 'PUT').at(-1), { method: 'PUT', path: '/api/vpn/subscriptions/work1', body: { name: 'Office' } });
  // The default: its name is fixed.
  await page.locator('.h5-subscription-row[data-id="default"] .h5-subscription-edit').click();
  await page.locator('#h5-subscription-form').waitFor();
  assert.equal(await page.locator('#h5-subscription-name').isDisabled(), true);
  await page.locator('#h5-subscription-cancel').click();
  await page.locator('#h5-subscription-form').waitFor({ state: 'detached' });
  // Delete asks first (the address cannot be put back); Cancel sends nothing, Delete sends the request.
  await page.locator('.h5-subscription-row[data-id="bad1"] .h5-subscription-delete').click();
  await page.locator('#h5-confirm-cancel').click();
  assert.equal(world.subCalls.filter(call => call.method === 'DELETE').length, 0);
  await page.locator('.h5-subscription-row[data-id="bad1"] .h5-subscription-delete').click();
  await page.getByText(/is removed on every device\. Its address cannot be put back/).waitFor();
  await page.locator('#h5-confirm-accept').click();
  await waitUntil(() => world.subCalls.some(call => call.method === 'DELETE'), 'the DELETE');
  assert.equal(world.subCalls.find(call => call.method === 'DELETE').path, '/api/vpn/subscriptions/bad1');
  await page.waitForFunction(() => !document.querySelector('.h5-subscription-row[data-id="bad1"]'));
  await closesWithExit(page, '#h5-subscriptions-close', '#h5-subscriptions-dialog');
  world.subs = SUBS();

  // The page of the app in Settings holds the same switch (the part `engine-proxy`).
  await closeApp(page);
  world.proxy = proxy('ready');
  await page.evaluate(() => window.H5UI.actions.openSettings('app:engine-proxy'));
  await page.locator('[data-page="app:engine-proxy"] #h5-sec-engine-proxy').waitFor();
  await waitStatus(page, 'Running on 127.0.0.1:41080');
  assert.deepEqual(await switchState(page), { checked: true, disabled: false });
  assert.equal((await page.locator('[data-page="app:engine-proxy"] #h5-engine-proxy-about').innerText()).trim(), TEXTS.about);
  assert.equal(await page.locator('[data-page="app:engine-proxy"] #h5-engine-proxy-row').count(), 1);

  assert.deepEqual(errors, []);
  await context.close();
}

async function phone(browser) {
  const world = { proxy: proxy('off'), calls: [], putError: null };
  const { context, page, errors } = await open(browser, world, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  await openApp(page);
  await settled(page);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.input), 'touch');

  // A top layer of 88dvh, a close button, nothing sideways.
  const layer = await page.locator('#h5-engine-proxy-page .h5-layer').boundingBox();
  assert.deepEqual([Math.round(layer.width), Math.abs(layer.height - 844 * 0.88) <= 2], [390, true], 'a top layer on a phone');
  assert.equal(await page.locator('.h5-app-sheet-close').getAttribute('aria-label'), 'Close');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll at 390px');
  const body = page.locator('.h5-app-sheet-body');
  assert.ok(await body.evaluate(node => node.scrollWidth <= node.clientWidth), 'the body does not scroll sideways');

  // The touch targets: the row is at least 44px high and as wide as its card; the text wraps inside the screen.
  const row = await page.locator('#h5-engine-proxy-row').boundingBox();
  assert.ok(row.height >= 44, `the switch row is ${row.height}px high`);
  const card = await page.locator('#h5-sec-engine-proxy').boundingBox();
  assert.ok(row.width >= card.width - 40, `the row spans its card (${row.width} of ${card.width})`);
  for (const id of ['h5-engine-proxy-about', 'h5-engine-proxy-profile']) {
    const box = await page.locator(`#${id}`).boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 390, `${id} stays inside the screen`);
  }
  assert.equal((await page.locator('#h5-engine-proxy-about').innerText()).trim(), TEXTS.about);

  // A tap on the row (not on the switch itself) sends the PUT and the line shows Starting….
  await page.locator('#h5-engine-proxy-row').tap({ position: { x: 20, y: 20 } });
  await waitUntil(() => puts(world).length === 1, 'the PUT of the tap');
  assert.deepEqual(puts(world)[0].body, { proxy_enabled: true });
  await waitStatus(page, 'Starting…');
  assert.deepEqual(await switchState(page), { checked: true, disabled: false });

  // The longest line of an error wraps inside the screen too.
  world.proxy = proxy('no_profile');
  await closeApp(page);
  await openApp(page);
  await waitStatus(page, 'Set up your VPN profile in the Android app first: the proxy uses it.');
  const line = await page.locator('.h5-engine-proxy-status-text').boundingBox();
  assert.ok(line.x >= 0 && line.x + line.width <= 390, 'the no-profile line stays inside the screen');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll with the longest line');
  assert.deepEqual(await switchState(page), { checked: false, disabled: true });
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'engine-proxy-390-no-profile.png') });

  // Back closes the dialog.
  await page.locator('.h5-app-sheet-close').tap();
  await page.locator('#h5-engine-proxy-page').waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await computer(browser);
    await phone(browser);
    console.log('Engine proxy: every state, the switch and its PUT, the polls, the notice of a failed PUT and the phone layout work.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
