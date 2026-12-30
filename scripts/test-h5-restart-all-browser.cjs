// "Restart all engines together" on the page: the notice that lists the engines and the Update dialog, with the endpoints mocked (no engine is updated or
// restarted). Base of the harness: test-h5-update-ready-browser.cjs. H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const SHOTS = process.env.H5_SHOT_DIR || '';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const pageErrors = [];

const idleState = (over = {}) => ({ requested: false, supported: true, unsupported_reason: null, state: 'idle', action: null, waiting_for: [], quiet_until: null, last_error: null, ...over });
const prepared = (version = '2.0.0', over = {}) => ({ version, commit: 'a'.repeat(40), at: '2026-12-24T10:00:00.000Z', deps: 'cached', restart_required: true, ...over });
const statusOf = (over = {}) => ({
  status: 'available', local_version: '1.0.0', remote_version: '2.0.0', boot_id: 'boot-a', install_type: 'git', is_update_admin: true, log: [], restart_required: true,
  last_checked_at: '2026-12-24T10:00:00.000Z', update_when_idle: idleState(), prepared: prepared(), preparing: false, prepare_error: null,
  background_updates: { enabled: true, supported: true }, ...over,
});
const engine = (over = {}) => ({ id: 7, name: 'K01', linked: true, version: '1.0.0', state: 'ready', idle: true, busy: [], ...over });
const viewOf = (over = {}) => ({ target: '2.0.0', self: engine({ id: 'local', name: 'TM1' }), engines: [engine()], multi: true, quiet_minutes: 10, request: null, is_update_admin: true, ...over });
const world = (over = {}) => ({ status: statusOf(), servers: [{ id: 7, name: 'K01' }], pageKeys: {}, applied: 0, idle: [], navigations: 0, puts: [], posts: [], view: viewOf(), ...over });
const sleep = ms => new Promise(done => setTimeout(done, ms));
const waitFor = async (check, what, ms = 5000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail(`timed out: ${what}`);
    await sleep(20);
  }
};

async function open(browser, w, { phone = false, zh = false } = {}) {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : { viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(({ chinese }) => {
    window.WebSocket = class {
      constructor() { this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    const interval = window.setInterval;
    window.setInterval = (run, ms, ...rest) => interval(run, ms === 60000 ? 200 : ms, ...rest);
    try { localStorage.setItem('h5-task:local', '1'); if (chinese) localStorage.setItem('ta-lang', 'zh'); } catch { /* not the page origin */ }
  }, { chinese: zh });
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const method = request.method();
    const json = (body, code = 200) => route.fulfill({ status: code, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') {
      if (request.isNavigationRequest()) w.navigations += 1;
      return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    }
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname === '/api/page-state') {
      if (method === 'PUT') Object.assign(w.pageKeys, JSON.parse(request.postData() || '{}').keys || {});
      const keys = Object.fromEntries(Object.entries(w.pageKeys));
      return json({ instance_id: 'self', version: Date.now(), recent: [], keys, peers: [] });
    }
    if (pathname === '/api/system/update-status' || pathname === '/api/system/check-update') return json(w.status);
    if (pathname === '/api/system/version') return json({ boot_id: w.status.boot_id });
    if (pathname === '/api/system/update-notified') return json({});
    if (pathname === '/api/system/apply-update') { w.applied += 1; w.status = { ...w.status, status: 'updating', stage: 'installing', message: 'Updating…', prepared: null }; return json({ accepted: true }, 202); }
    if (pathname === '/api/system/update-when-idle') {
      w.idle.push('local');
      w.status = { ...w.status, update_when_idle: idleState({ requested: true, state: 'waiting', action: 'update', waiting_for: [{ code: 'terminal_running', count: 1 }] }) };
      return json({ ...w.status, requested: true });
    }
    if (pathname === '/api/system/update-background') {
      w.puts.push(JSON.parse(request.postData()));
      w.status = { ...w.status, background_updates: { enabled: w.puts.at(-1).enabled, supported: true }, ...(w.puts.at(-1).enabled ? {} : { prepared: null }) };
      return json(w.status.background_updates);
    }
    if (pathname === '/api/system/update-notes') return json({ notes: w.notes || [] });
    if (pathname === '/api/system/restart-all') {
      if (method === 'POST') { const body = JSON.parse(request.postData()); w.posts.push(body); w.view = { ...w.view, request: { mode: body.mode, phase: 'waiting', failed: null, dependents: [] } }; }
      if (method === 'DELETE') { w.posts.push('cancel'); w.view = { ...w.view, request: null }; }
      return json(w.view);
    }
    if (pathname === '/api/system/restart-all/anyway') { w.posts.push('anyway'); return json(w.view); }
    if (pathname === '/api/service-links') return json({ supported: true, links: [{ state: 'linked', remote_server_id: 7 }] });
    if (pathname === '/api/remote-servers') return json(w.servers);
    if (/^\/api\/remote-servers\/\d+\/check-update$/.test(pathname)) return json(statusOf({ prepared: prepared('2.0.0') }));
    const asked = /^\/api\/remote-servers\/(\d+)\/update-when-idle$/.exec(pathname);
    if (asked) { w.idle.push(asked[1]); return json({ requested: true, status: 'available' }); }
    if (pathname === '/api/tasks') return json([{ id: 1, title: 'Alpha', status: 'doing' }]);
    if (pathname === '/api/task-groups') return json([{ key: 'doing', name: 'Doing', sort_order: 1 }]);
    if (pathname === '/api/tasks/terminal-activity' || pathname === '/api/tasks/terminal-subagents') return json({});
    if (/^\/api\/tasks\/\d+\/terminals$/.test(pathname)) return json([{ terminal_id: 'default', title: 'Terminal 1' }]);
    if (pathname === '/api/oss/config') return json({ enabled: false });
    if (/\/terminal\/ack$/.test(pathname)) return json({ success: true });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.locator('#h5-update').waitFor({ state: 'attached' });
  return { context, page };
}

const NOTICE = '.h5-notice-event[data-kind="update"]';
const button = (page, id) => page.locator(`.h5-notice-action-button[data-action="${id}"]`);
const shot = async (page, name) => { if (SHOTS) { await sleep(600); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
const openDialog = async page => { await page.evaluate(() => window.H5UI.actions.openUpdate()); await page.locator('#h5-update-dialog [role="dialog"]').waitFor(); };
const noticeText = page => page.locator('.h5-notices').first().textContent();
const actions = page => page.locator('.h5-notice-action-button').evaluateAll(list => list.map(node => node.dataset.action));

const SCENARIOS = {
  async 'what the newer versions bring stands between the text and the engine rows'(browser) {
    const notes = ['Fix the desktop browser bookmark sync server error', 'Let terminal agents create scheduled scripts, with the schedule shown in T-Attention', 'Chat view: a suggested next message over the input box']
      .flatMap((note, index) => [0, 1].map(half => ({ version: `1.${9 - index * 2 - half}.0`, note: `${note}. The list scrolls inside the notice when it is long.` })));
    for (const phone of [false, true]) {
      const { context, page } = await open(browser, world({ notes }), { phone });
      await page.locator(`${NOTICE} .h5-release-notes`).waitFor();
      const top = selector => page.locator(`${NOTICE} ${selector}`).first().evaluate(node => node.getBoundingClientRect().top);
      assert.ok(await top('.h5-notice-message') < await top('.h5-release-notes') && await top('.h5-release-notes') < await top('.h5-notice-engines'));
      const last = await button(page, 'later').boundingBox();
      assert.ok(last.y + last.height <= (phone ? 844 : 900), JSON.stringify(last));
      await shot(page, `notes-engines-${phone ? 390 : 1440}`);
      await context.close();
    }
  },
  async 'the notice lists the engines; Restart all asks, is kept, and can be cancelled'(browser) {
    for (const phone of [false, true]) {
      const w = world();
      const { context, page } = await open(browser, w, { phone });
      const size = phone ? 390 : 1440;
      await page.locator('.h5-notice-engines').waitFor();
      assert.deepEqual(await actions(page), ['all', 'idle', 'only', 'later']);
      assert.match(await noticeText(page), /T-Agent 2\.0\.0 is ready.*TM1.*This machine · last.*Ready.*K01.*First.*Ready/s);
      assert.match(await button(page, 'only').textContent(), /Some features may not work until the others restart/);
      if (phone) assert.ok((await page.locator('.h5-notice-action-button').evaluateAll(list => list.map(node => node.getBoundingClientRect().height))).every(height => height >= 44));
      await shot(page, `all-ready-${size}`);
      w.view = { ...w.view, engines: [engine({ state: 'downloading' })] };
      await page.waitForFunction(() => /Downloading/.test(document.querySelector('.h5-notice-engines').textContent), null, { timeout: 9000 });
      await shot(page, `one-downloading-${size}`);
      await button(page, 'all').click();
      await waitFor(() => w.posts.length === 1, 'the request was sent');
      assert.equal(w.posts[0].mode, 'now');
      await page.waitForFunction(() => /restarts together once K01 has downloaded it/.test(document.querySelector('.h5-notices').textContent));
      assert.deepEqual(await actions(page), ['cancel', 'only', 'hide']);
      await shot(page, `kept-${size}`);
      await button(page, 'cancel').click();
      await waitFor(() => w.posts.includes('cancel'), 'cancelled');
      await button(page, 'all').waitFor();
      assert.equal(w.applied, 0);
      await context.close();
    }
  },
  async 'When all idle waits, offers to restart now or to cancel, and can be hidden'(browser) {
    const w = world({ view: viewOf({ engines: [engine({ idle: false, busy: [{ code: 'terminal_running', count: 1 }] })] }) });
    const { context, page } = await open(browser, w, { phone: true });
    await button(page, 'idle').click();
    await waitFor(() => w.posts.length === 1 && w.posts[0].mode === 'idle', 'asked to wait for idle');
    await page.waitForFunction(() => /Waiting for K01 to be idle/.test(document.querySelector('.h5-notices').textContent));
    assert.deepEqual(await actions(page), ['now', 'cancel', 'hide']);
    await shot(page, 'waiting-idle-390');
    await button(page, 'hide').click();
    await page.locator(NOTICE).waitFor({ state: 'detached' });
    await sleep(600);
    assert.equal(await page.locator(NOTICE).count(), 0);
    await context.close();
  },
  async 'an offline engine is named, a failure offers to restart anyway, and without another engine the notice is the plain one'(browser) {
    const w = world({ view: viewOf({ engines: [engine({ state: 'offline' }), engine({ id: 8, name: 'T01', state: 'done' })] }) });
    const { context, page } = await open(browser, w, { phone: true });
    await page.locator('.h5-notice-engines').waitFor();
    assert.match(await button(page, 'all').textContent(), /Restart online engines.*Only TM1 needs a restart; K01 is told when online/s);
    await shot(page, 'one-offline-390');
    w.view = viewOf({ request: { mode: 'now', phase: 'stopped', failed: { id: 7, name: 'K01', reason: 'DID_NOT_COME_BACK' }, dependents: [] } });
    await button(page, 'anyway').waitFor({ timeout: 9000 });
    assert.match(await noticeText(page), /K01 failed: It did not come back\. TM1 was not restarted\./);
    await shot(page, 'failed-390');
    await button(page, 'anyway').click();
    await waitFor(() => w.posts.includes('anyway'), 'anyway was sent');
    await context.close();
    const plain = world({ view: viewOf({ multi: false, engines: [engine({ state: 'done' })] }) });
    const alone = await open(browser, plain);
    await alone.page.locator(NOTICE).waitFor();
    assert.deepEqual(await actions(alone.page), ['Restart now', 'When idle', 'Later']);
    await alone.context.close();
  },
  async '"Later" hides the list, and "Only this one" applies here'(browser) {
    const w = world();
    const first = await open(browser, w);
    await button(first.page, 'later').click();
    await first.page.locator(NOTICE).waitFor({ state: 'detached' });
    await waitFor(() => w.pageKeys['update-later'] && w.pageKeys['update-later'].v['2.0.0'], 'kept in the shared page state');
    await first.context.close();
    const other = world();
    const second = await open(browser, other);
    await button(second.page, 'only').click();
    await waitFor(() => other.applied === 1, 'this machine only was updated');
    assert.deepEqual(other.posts, []);
    await second.context.close();
  },
  async 'the Update dialog: Restart all now and Update all ask this machine, and the rows follow'(browser) {
    for (const [zh, phone] of [[false, true], [false, false], [true, true]]) {
      const w = world({ view: viewOf({ engines: [engine({ state: 'downloading' })] }) });
      const { context, page } = await open(browser, w, { phone, zh });
      await page.locator(NOTICE).waitFor();
      await shot(page, `notice-${zh ? 'zh-' : ''}${phone ? 390 : 1440}`);
      await openDialog(page);
      await page.locator('#h5-update-all').waitFor();
      await page.waitForFunction(() => /restart|\u91cd\u542f/i.test(document.getElementById('h5-update-now').textContent));
      await shot(page, `update-dialog-${zh ? 'zh-' : ''}${phone ? 390 : 1440}`);
      if (!zh) {
        assert.equal((await page.locator('#h5-update-now').textContent()).trim(), 'Restart all now');
        await page.locator('#h5-update-now').click();
        await waitFor(() => w.posts.length === 1, 'asked');
        assert.deepEqual(w.posts[0], { confirm: true, mode: 'now', add: [], skip: [] });
        await page.waitForFunction(() => /Downloading in the background/.test((document.querySelector('[data-engine="7"] .h5-update-linked-state') || {}).textContent || ''));
        w.view = { ...w.view, engines: [engine({ state: 'restarting' })] };
        await page.waitForFunction(() => /Engine restarting/.test(document.querySelector('[data-engine="7"]').textContent), null, { timeout: 9000 });
        assert.equal(w.applied, 0, 'this machine is left to the server');
      }
      await context.close();
    }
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
  console.log('Restart all on the page passed.');
})().catch(error => { console.error(error); process.exit(1); });
