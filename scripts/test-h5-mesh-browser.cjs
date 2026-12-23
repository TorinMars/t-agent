// The Private network app on the page (scripts/h5-shell/MeshApp.jsx, mesh-model.mjs; "The page" in docs/design/private-network.md) in real Chromium with the engine stubbed by routes
// (GET and PUT /api/mesh, PUT /api/apps/mesh, GET /api/apps). 1440x900: the app opens as a dialog with its switch, the state line, the subnet, the hub, this computer's address,
// the members with their handshake, the routes field and the lines of what is not done yet; the switch sends { on }; saving the routes sends { gateway_routes }; a refusal of the
// engine is a notice; an engine without the route says it is too old; a state of needs-key and of error show their sentences. 390x844 touch: the dialog is full screen, the switch
// row is at least 44px high and nothing scrolls sideways. SHOTS=<folder> saves screenshots.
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
const NOW = Math.floor(Date.now() / 1000);

const status = (state, extra = {}) => ({
  enabled: state !== 'off', supported: true, state, error: '', since: NOW - 60, subnet: '10.8.8.0/24', hub: { host: '82.156.109.160', port: 13820 },
  self: { id: 'inst-tm1', address: '10.8.8.10', gatewayRoutes: ['192.168.1.0/24'], proxy: state === 'running' ? '127.0.0.1:13831' : null, proxyPort: 13831, lastHandshake: state === 'running' ? NOW - 5 : 0, rxBytes: 1, txBytes: 2, flows: 0 },
  binary: { state: 'ready' }, has_control_key: state !== 'needs-key',
  members: [{ id: 'inst-tm1', name: 'TM1', kind: 'engine', address: '10.8.8.10', routes: ['192.168.1.0/24'], self: true, lastHandshake: state === 'running' ? NOW - 5 : 0 }],
  ...extra,
});

async function open(browser, world, viewport) {
  const context = await browser.newContext(viewport);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => { window.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() { this.readyState = 3; } }; window.WebSocket.OPEN = 1; });
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const method = request.method();
    const body = request.postData() ? JSON.parse(request.postData()) : null;
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname === '/api/mesh') {
      world.calls.push({ method, body });
      if (world.missing) return json(route, { error: 'not mocked' }, 404);
      if (method === 'PUT') {
        if (world.putError) return json(route, { error: 'MESH_BAD_ROUTE', message: 'Bad route' }, 400);
        world.status = { ...world.status, self: { ...world.status.self, gatewayRoutes: body.gateway_routes } };
      }
      return json(route, world.status);
    }
    if (pathname === '/api/apps/mesh') { world.calls.push({ method, path: pathname, body }); world.status = status(body.on ? 'starting' : 'off'); return json(route, { id: 'mesh', on: body.on }); }
    if (pathname === '/api/apps') {
      return json(route, { platform: 'web', apps: [{ id: 'mesh', title: 'Private network', summary: 'x', icon: 'link', kind: 'app', platforms: ['web'], default: 'off', on: true, can_disable: true, pinnable: true, pinned: false }], pins: { order: [], bar: null, rail: [], max_bar: 1, max_rail: 3 } });
    }
    if (pathname === '/api/system/version') return json(route, { app_version: '2.279.0', boot_id: 'b1', engine_name: 'TM1', instance_id: 'inst-tm1' });
    if (pathname === '/api/remote-servers') return json(route, []);
    if (pathname === '/api/task-order') return json(route, { order: [], updated_at: 1 });
    if (pathname === '/api/task-list/hidden-devices') return json(route, { hidden: [] });
    if (pathname === '/api/tasks') return json(route, [{ id: 1, title: 'SELF-TAGENT', status: 'doing', archived_at: null }]);
    if (pathname === '/api/task-groups') return json(route, [{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (pathname.endsWith('/terminal-activity') || pathname.endsWith('/terminal-subagents') || pathname === '/api/tasks/terminal-activity') return json(route, {});
    if (/\/terminals$/.test(pathname)) return json(route, []);
    return json(route, { error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && typeof window.H5UI.actions.openMesh === 'function', null, { timeout: 15000 });
  return { context, page, errors };
}

async function openApp(page) {
  await page.evaluate(() => window.H5UI.actions.openMesh());
  await page.locator('#h5-mesh-page').waitFor();
  await page.locator('#h5-mesh-state, #h5-mesh-unavailable').first().waitFor();
}
const text = (page, selector) => page.locator(selector).innerText();
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `mesh-${name}.png`) }); } };

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  try {
    // ---- wide ----
    const world = { status: status('running'), calls: [] };
    const wide = await open(browser, world, { viewport: { width: 1440, height: 900 } });
    await openApp(wide.page);
    assert.equal((await text(wide.page, '#h5-mesh-state')).trim(), 'Connected to the hub');
    assert.equal((await text(wide.page, '#h5-mesh-subnet')).replace(/\s+/g, ' '), 'Subnet 10.8.8.0/24');
    assert.match(await text(wide.page, '#h5-mesh-hub'), /82\.156\.109\.160:13820/);
    assert.match(await text(wide.page, '#h5-mesh-address'), /10\.8\.8\.10/);
    assert.match(await text(wide.page, '#h5-mesh-handshake'), /\d+ s ago/);
    assert.match(await text(wide.page, '#h5-mesh-proxy'), /127\.0\.0\.1:13831/);
    assert.match(await text(wide.page, '#h5-mesh-members'), /TM1 \(this computer\)\s+10\.8\.8\.10 · \d+ s ago/);
    assert.equal(await wide.page.locator('#h5-mesh-switch').isChecked(), true);
    // The app's name is on the page once (the panel title), and there are no notes for developers.
    assert.equal((await text(wide.page, '#h5-mesh-page')).split('Private network').length - 1, 1);
    assert.doesNotMatch(await text(wide.page, '#h5-mesh-page'), /Not done yet|for now\./);
    await shot(wide.page, 'wide');

    await wide.page.locator('#h5-mesh-routes').fill('192.168.1.0/24, 192.168.50.0/24');
    await wide.page.locator('#h5-mesh-routes-save').click();
    await wide.page.waitForFunction(() => document.getElementById('h5-mesh-routes-save').disabled);
    assert.deepEqual(world.calls.filter(call => call.method === 'PUT' && !call.path).at(-1).body, { gateway_routes: ['192.168.1.0/24', '192.168.50.0/24'] });

    await wide.page.locator('#h5-mesh-switch').click();
    await wide.page.waitForFunction(() => document.getElementById('h5-mesh-state') && /off|Joining/.test(document.getElementById('h5-mesh-state').innerText));
    assert.deepEqual(world.calls.find(call => call.path === '/api/apps/mesh').body, { on: false });

    world.status = status('needs-key');
    await wide.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await wide.page.waitForFunction(() => /no control key/.test(document.getElementById('h5-mesh-state').innerText));
    world.status = status('error', { error: 'address 10.8.8.10 is used by another member' });
    await wide.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await wide.page.waitForFunction(() => /used by another member/.test(document.getElementById('h5-mesh-state').innerText));

    world.putError = true;
    await wide.page.locator('#h5-mesh-routes').fill('8.8.8.0/24');
    await wide.page.locator('#h5-mesh-routes-save').click();
    await wide.page.getByText('Could not save the routes').first().waitFor();
    assert.deepEqual(wide.errors, []);
    await wide.context.close();

    // ---- an older engine ----
    const old = { status: status('running'), calls: [], missing: true };
    const older = await open(browser, old, { viewport: { width: 1440, height: 900 } });
    await openApp(older.page);
    assert.match(await text(older.page, '#h5-mesh-unavailable'), /too old for the private network/);
    await older.context.close();

    // ---- phone ----
    const phoneWorld = { status: status('running'), calls: [] };
    const phone = await open(browser, phoneWorld, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 });
    await openApp(phone.page);
    const box = await phone.page.locator('#h5-mesh-switch-row').boundingBox();
    assert.ok(box.height >= 44, `the switch row is ${box.height}px high`);
    const overflow = await phone.page.evaluate(() => { const body = document.querySelector('#h5-mesh-page .h5-app-sheet-body'); return body.scrollWidth - body.clientWidth; });
    assert.ok(overflow <= 0, `nothing scrolls sideways (${overflow}px)`);
    await shot(phone.page, 'phone');
    assert.deepEqual(phone.errors, []);
    await phone.context.close();
    console.log('test-h5-mesh-browser: ok');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
