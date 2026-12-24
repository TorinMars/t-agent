// The Shared clipboard app on the page (scripts/h5-shell/ClipboardApp.jsx; docs/design/shared-clipboard.md) in real Chromium with the engine stubbed by routes.
// 1440x900: the app opens as a dialog with the history (text and image, device and time), search sends q, Copy puts the text on the (stubbed) clipboard,
// Delete removes with Undo, Clear all asks first, a device switch sends { share }, and a change of the long poll shows the new entry. Pins: the button, the
// capsule with the letter, pinned first under their label, the server's error at the limit, "Clear unpinned" keeps the pins, a pin made elsewhere appears,
// the hint of this Mac's shortcut. 390x844 touch: full screen, the switch rows and buttons are at least 44px and nothing scrolls sideways; the same in
// Chinese. SHOTS=<folder> saves screenshots.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');

const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.SHOTS || '';
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpzvQAAAABJRU5ErkJggg==', 'base64');
const NOW = Date.now();
const entry = (id, kind, text, source = { kind: 'engine', id: 'inst-k01', name: 'K01' }) => ({ id, kind, text, truncated: false, mime: kind === 'image' ? 'image/png' : 'text/plain', size: 10, created_at: NOW - 60_000, updated_at: NOW, deleted: false, source });

async function open(browser, world, viewport) {
  const context = await browser.newContext(viewport);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() { this.readyState = 3; } };
    window.copied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.copied.push(text); } } });
  });
  if (world.lang) await page.addInitScript(lang => { localStorage.setItem('ta-lang', lang); }, world.lang);
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    const method = request.method();
    const body = request.postData() ? JSON.parse(request.postData()) : null;
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname.startsWith('/api/clipboard')) {
      world.calls.push({ method, path: pathname, query: url.search, body });
      if (pathname.endsWith('/image')) return route.fulfill({ contentType: 'image/png', body: PIXEL });
      if (pathname === '/api/clipboard/changes') {
        const after = Number(url.searchParams.get('after'));
        for (let i = 0; i < 100 && world.seq === after; i += 1) await new Promise(resolve => setTimeout(resolve, 50));
        return json(route, { seq: world.seq, entries: [], cleared_at: 0, enabled: true }).catch(() => {});
      }
      if (pathname === '/api/clipboard/devices') return json(route, { devices: world.devices });
      if (pathname.startsWith('/api/clipboard/devices/')) {
        world.devices = world.devices.map(device => (pathname.endsWith(device.instance_id) ? { ...device, share: body.share, state: body.share ? 'running' : 'paused' } : device));
        return json(route, { devices: world.devices });
      }
      if (method === 'PUT' && pathname.endsWith('/pin')) {
        const found = world.entries.find(item => pathname.includes(`/${item.id}/`));
        if (body.pinned && world.full) return json(route, { error: 'CLIPBOARD_PIN_LIMIT', message: 'No more than 19 entries can be pinned.' }, 409);
        setPin(world, found, body.pinned);
        return json(route, { entry: found, pins: pinsOf(world) });
      }
      if (method === 'DELETE' && pathname === '/api/clipboard') {
        world.entries = url.searchParams.get('keep') === 'pins' ? pinsOf(world) : [];
        world.seq += 1;
        return json(route, { ok: true, removed: 2 });
      }
      if (method === 'DELETE') {
        world.deleted = world.entries.find(item => pathname.endsWith(item.id));
        world.entries = world.entries.filter(item => item !== world.deleted);
        return json(route, { ok: true, undo: { kind: 'clipboard', window_ms: 300000 } });
      }
      if (pathname.endsWith('/restore')) { world.entries.unshift(world.deleted); return json(route, { entry: world.deleted }); }
      const q = (url.searchParams.get('q') || '').toLowerCase();
      const match = item => !q || item.text.toLowerCase().includes(q);
      const pins = pinsOf(world).filter(match);
      return json(route, { entries: [...pins, ...world.entries.filter(item => !item.pin && match(item))], pins, more: false, seq: world.seq, device: { state: 'running', share: true, error: '' }, enabled: true, history_panel: true, limits: {} });
    }
    if (pathname === '/api/apps') {
      return json(route, { platform: 'web', apps: [{ id: 'clipboard', title: 'Shared clipboard', summary: 'x', icon: 'copy', kind: 'app', platforms: ['web'], default: 'off', on: true, can_disable: true, pinnable: true, pinned: false }], pins: { order: [], bar: null, rail: [], max_bar: 1, max_rail: 3 } });
    }
    if (pathname === '/api/system/version') return json(route, { app_version: '2.281.0', boot_id: 'b1', engine_name: 'TM1', instance_id: 'inst-tm1' });
    if (pathname === '/api/remote-servers') return json(route, []);
    if (pathname === '/api/task-order') return json(route, { order: [], updated_at: 1 });
    if (pathname === '/api/task-list/hidden-devices') return json(route, { hidden: [] });
    if (pathname === '/api/tasks') return json(route, [{ id: 1, title: 'SELF-TAGENT', status: 'doing', archived_at: null }]);
    if (pathname === '/api/task-groups') return json(route, [{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (pathname.endsWith('/terminal-activity') || pathname.endsWith('/terminal-subagents')) return json(route, {});
    if (/\/terminals$/.test(pathname)) return json(route, []);
    return json(route, { error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && typeof window.H5UI.actions.openClipboard === 'function', null, { timeout: 15000 });
  await page.evaluate(() => window.H5UI.actions.openClipboard());
  await page.locator('.h5-clip-entry').first().waitFor();
  return { context, page, errors };
}

const pinsOf = world => world.entries.filter(item => item.pin).sort((a, b) => a.pinned_at - b.pinned_at);
function setPin(world, item, pinned) {
  const taken = new Set(pinsOf(world).map(other => other.pin));
  item.pin = pinned ? [...'bcdefghijklmnorstux'].find(letter => !taken.has(letter)) : '';
  item.pinned_at = pinned ? Math.max(0, ...pinsOf(world).map(other => other.pinned_at || 0)) + 1 : 0;
  world.seq += 1;
}
const world = () => ({
  seq: 3, calls: [], entries: [entry('e1', 'text', 'hello from K01'), entry('e2', 'image', '', { kind: 'phone', id: 'p1', name: 'Pixel' })],
  devices: [
    { instance_id: 'inst-tm1', name: 'TM1', self: true, online: true, supported: true, share: true, state: 'running', error: '' },
    { instance_id: 'inst-k01', name: 'K01', self: false, online: true, supported: true, share: true, state: 'running', error: '' },
  ],
});
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `clipboard-${name}.png`) }); } };

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  try {
    const wideWorld = world();
    const { page, context, errors } = await open(browser, wideWorld, { viewport: { width: 1440, height: 900 } });
    assert.equal(await page.locator('.h5-clip-entry').count(), 2);
    assert.match(await page.locator('.h5-clip-entry[data-id="e1"]').innerText(), /hello from K01[\s\S]*K01 · /);
    await page.locator('.h5-clip-entry[data-id="e2"] .h5-clip-image').waitFor();
    await page.locator('.h5-clip-device[data-instance="inst-k01"]').waitFor();
    await shot(page, 'wide');

    await page.locator('.h5-clip-entry[data-id="e1"] .h5-clip-copy').click();
    await page.waitForFunction(() => window.copied.length === 1);
    assert.deepEqual(await page.evaluate(() => window.copied), ['hello from K01']);

    await page.locator('.h5-clip-device[data-instance="inst-k01"] input').click();
    await page.waitForFunction(() => !document.querySelector('.h5-clip-device[data-instance="inst-k01"] input').checked);
    assert.deepEqual(wideWorld.calls.find(call => call.method === 'PUT').body, { share: false });

    wideWorld.entries.unshift(entry('e3', 'text', 'arrived later'));
    wideWorld.seq += 1;
    await page.locator('.h5-clip-entry[data-id="e3"]').waitFor();

    await page.locator('#h5-clip-search').fill('later');
    await page.waitForFunction(() => document.querySelectorAll('.h5-clip-entry').length === 1);
    await page.locator('#h5-clip-search').fill('');
    await page.waitForFunction(() => document.querySelectorAll('.h5-clip-entry').length === 3);

    await page.locator('.h5-clip-entry[data-id="e1"] .h5-clip-delete').click();
    await page.locator('.h5-clip-entry[data-id="e1"]').waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Undo' }).first().click();
    await page.locator('.h5-clip-entry[data-id="e1"]').waitFor();

    // Pins.
    await page.locator('#h5-clip-panel-hint').getByText('On this Mac: Shift+Command+V opens the history at the pointer.').waitFor();
    const order = () => page.locator('.h5-clip-entry').evaluateAll(rows => rows.map(row => `${row.dataset.pin || '-'}:${row.dataset.id}`));
    await page.locator('.h5-clip-entry[data-id="e1"] .h5-clip-pin').click();
    await page.getByText('Pinned as B').waitFor();
    assert.equal((await order())[0], 'b:e1');
    assert.equal(await page.locator('.h5-clip-entry[data-id="e1"] .h5-clip-letter').innerText(), 'B');
    assert.equal(await page.locator('.h5-clip-entry[data-id="e1"] .h5-clip-pin').getAttribute('aria-label'), 'Unpin');
    assert.deepEqual((await page.locator('.h5-clip-group').allInnerTexts()).map(text => text.toLowerCase()), ['pinned entries', 'recent']);
    // A pin made elsewhere (another device, the API) appears without a reload.
    setPin(wideWorld, wideWorld.entries.find(item => item.id === 'e2'), true);
    await page.locator('.h5-clip-entry[data-id="e2"][data-pin="c"]').waitFor();
    assert.deepEqual((await order()).slice(0, 2), ['b:e1', 'c:e2']);
    await shot(page, 'pins-wide');
    await page.locator('.h5-clip-entry[data-id="e2"] .h5-clip-pin').click();
    await page.getByText('Unpinned').waitFor();
    await page.locator('.h5-clip-entry[data-id="e2"]:not([data-pin])').waitFor();
    wideWorld.full = true;
    await page.locator('.h5-clip-entry[data-id="e3"] .h5-clip-pin').click();
    await page.getByText('No more than 19 entries can be pinned.').waitFor();
    wideWorld.full = false;
    await page.locator('#h5-clip-clear').click();
    await page.locator('#h5-confirm-extra').waitFor();
    await page.waitForTimeout(400);
    await shot(page, 'clear-wide');
    await page.locator('#h5-confirm-extra').click();
    await page.waitForFunction(() => document.querySelectorAll('.h5-clip-entry').length === 1);
    assert.equal(wideWorld.calls.findLast(call => call.method === 'DELETE').query, '?keep=pins');
    assert.deepEqual(await order(), ['b:e1']);

    await page.locator('#h5-clip-clear').click();
    await page.getByText('Clear the whole history?').waitFor();
    assert.equal(wideWorld.calls.filter(call => call.method === 'DELETE' && call.path === '/api/clipboard').length, 1, 'nothing is removed before the answer');
    await page.getByRole('button', { name: 'Clear all' }).last().click();
    await page.locator('#h5-clip-empty').waitFor();
    assert.deepEqual(errors, []);
    await context.close();

    const phoneWorld = world();
    setPin(phoneWorld, phoneWorld.entries[0], true);
    const phone = await open(browser, phoneWorld, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 });
    await phone.page.locator('.h5-clip-device').first().waitFor();
    for (const selector of ['.h5-clip-device', '.h5-clip-pin', '.h5-clip-copy', '.h5-clip-delete', '#h5-clip-add']) {
      const box = await phone.page.locator(selector).first().boundingBox();
      assert.ok(box.height >= 43.5, `${selector} is ${box.height}px high`);
    }
    const overflow = await phone.page.evaluate(() => { const body = document.querySelector('#h5-clipboard-page .h5-app-sheet-body'); return body.scrollWidth - body.clientWidth; });
    assert.ok(overflow <= 0, `nothing scrolls sideways (${overflow}px)`);
    await shot(phone.page, 'phone');
    assert.deepEqual(phone.errors, []);
    await phone.context.close();

    const zhWorld = { ...world(), lang: 'zh' };
    setPin(zhWorld, zhWorld.entries[0], true);
    const zh = await open(browser, zhWorld, { viewport: { width: 1440, height: 900 } });
    await zh.page.getByText('\u5df2\u56fa\u5b9a', { exact: true }).waitFor();
    await zh.page.getByText('\u5728\u8fd9\u53f0 Mac \u4e0a\uff1a\u6309 Shift+Command+V \u5728\u9f20\u6807\u4f4d\u7f6e\u6253\u5f00\u5386\u53f2\u3002').waitFor();
    assert.equal(await zh.page.locator('.h5-clip-entry[data-id="e1"] .h5-clip-pin').getAttribute('aria-label'), '\u53d6\u6d88\u56fa\u5b9a');
    await zh.page.locator('.h5-clip-entry[data-id="e2"] .h5-clip-pin').click();
    await zh.page.getByText('\u5df2\u56fa\u5b9a\u4e3a C').waitFor();
    assert.match(await zh.page.locator('.h5-clip-device[data-instance="inst-k01"] input').getAttribute('aria-label'), /K01/);
    await zh.page.locator('#h5-clip-clear').click();
    await zh.page.getByRole('button', { name: '\u6e05\u9664\u672a\u56fa\u5b9a\u7684' }).waitFor();
    await zh.page.waitForTimeout(400);
    await shot(zh.page, 'clear-zh');
    assert.deepEqual(zh.errors, []);
    await zh.context.close();
    console.log('test-h5-clipboard-browser: ok');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
