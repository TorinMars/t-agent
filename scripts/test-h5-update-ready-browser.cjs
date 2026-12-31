// Updates downloaded in the background, on the page (scripts/h5-shell/update-ready.mjs, Update.jsx, UpdateDialog.jsx) in real Chromium with the endpoints
// mocked: the sticky notice "T-Agent {version} is ready" (administrator only), Restart now, When idle, Later (on every device, until a newer version), the
// Update dialog's texts and switch, a phone and the Chinese interface. H5_SHOT_DIR=<dir> saves screenshots.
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
const world = (over = {}) => ({ status: statusOf(), servers: [], pageKeys: {}, applied: 0, idle: [], navigations: 0, puts: [], ...over });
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
    if (pathname === '/api/system/update-notes') return json({ notes: w.notes || [] });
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
    if (pathname === '/api/service-links') return json({ supported: true, links: [] });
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
const button = (page, label) => page.locator(`.h5-notice-action-button[data-action="${label}"]`);
const shot = async (page, name) => { if (SHOTS) { await sleep(500); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
const openDialog = async page => { await page.evaluate(() => window.H5UI.actions.openUpdate()); await page.locator('#h5-update-dialog [role="dialog"]').waitFor(); };

const NOTES = Array.from({ length: 12 }, (_, index) => ({ version: `1.${12 - index}.0`, note: `Change number ${12 - index}: a note long enough to wrap onto a second and a third line on a phone screen, as release notes do.` }));

const SCENARIOS = {
  async 'the notice and the dialog list what the newer versions bring, scrolling inside, with the buttons in reach'(browser) {
    for (const phone of [false, true]) {
      const w = world({ notes: NOTES, servers: [] });
      const { context, page } = await open(browser, w, { phone });
      await page.locator(`${NOTICE} .h5-release-notes`).waitFor();
      assert.equal(await page.locator(`${NOTICE} .h5-release-note`).count(), 12);
      assert.match(await page.locator(`${NOTICE} .h5-release-note`).first().textContent(), /^v1\.12\.0Change number 12/);
      const box = await page.locator(`${NOTICE} .h5-release-notes`).evaluate(node => ({ height: node.clientHeight, full: node.scrollHeight, translate: node.getAttribute('translate') }));
      assert.ok(box.height <= 200 && box.full > box.height && box.translate === 'no', JSON.stringify(box));
      const later = await button(page, 'Later').boundingBox();
      assert.ok(later.y + later.height <= (phone ? 844 : 900), `the last button is on screen: ${JSON.stringify(later)}`);
      await shot(page, `notice-notes-${phone ? 390 : 1440}`);
      const rect = await page.locator(`${NOTICE} .h5-release-notes`).boundingBox();
      const x = rect.x + rect.width / 2;
      if (phone) {
        const touch = await context.newCDPSession(page);
        const send = (type, y) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
        await send('touchStart', rect.y + rect.height - 10);
        for (let step = 1; step <= 8; step += 1) await send('touchMove', rect.y + rect.height - 10 - step * 15);
        await send('touchEnd');
      } else {
        await page.mouse.move(x, rect.y + rect.height / 2);
        await page.mouse.wheel(0, 150);
      }
      await page.waitForFunction(() => document.querySelector('.h5-notice-event .h5-release-notes').scrollTop > 0);
      await sleep(400);
      assert.equal(await page.locator(NOTICE).count(), 1, 'scrolling does not dismiss it');
      assert.equal(await page.locator('.h5-notice-dim').count(), 0, 'nor open it');
      assert.ok(!(await page.locator(NOTICE).getAttribute('style'))?.includes('translate'), 'nor drag it');
      await openDialog(page);
      await page.locator('#h5-update-whats-new .h5-release-note').first().waitFor();
      assert.equal(await page.locator('#h5-update-whats-new .h5-release-note').count(), 12);
      await page.locator('#h5-update-whats-new').scrollIntoViewIfNeeded();
      await shot(page, `dialog-notes-${phone ? 390 : 1440}`);
      await context.close();
    }
  },
  async 'the notice appears for a prepared version, once, with its three choices'(browser) {
    const w = world();
    const { context, page } = await open(browser, w);
    await page.locator(NOTICE).waitFor();
    await sleep(700); // a few more reads of the status
    assert.equal(await page.locator(NOTICE).count(), 1);
    assert.match(await page.locator(NOTICE).textContent(), /T-Agent 2\.0\.0 is ready.*Restart to use it\. Sessions restart/s);
    for (const label of ['Restart now', 'When idle', 'Later']) await button(page, label).waitFor();
    assert.equal(await page.locator(`${NOTICE} .h5-notice-close`).count(), 0, 'it stays until a choice');
    await shot(page, 'notice-1440');
    w.status = { ...w.status, prepared: null };
    await page.locator(NOTICE).waitFor({ state: 'detached' });
    await context.close();
  },
  async 'nothing for someone who may not update, or while nothing is prepared, or after "When idle" was chosen elsewhere'(browser) {
    for (const over of [{ is_update_admin: false }, { prepared: null }, { update_when_idle: idleState({ requested: true, state: 'waiting' }) }]) {
      const w = world({ status: statusOf(over) });
      const { context, page } = await open(browser, w);
      await sleep(900);
      assert.equal(await page.locator(NOTICE).count(), 0, JSON.stringify(over));
      await context.close();
    }
  },
  async '"Restart now" applies the update, shows the stage and reloads when the new process answers'(browser) {
    const w = world();
    const { context, page } = await open(browser, w);
    await button(page, 'Restart now').click();
    await waitFor(() => w.applied === 1, 'apply-update was sent');
    await page.waitForFunction(() => /Updating/.test((document.getElementById('h5-update-state') || {}).textContent || ''));
    assert.equal(await page.locator(NOTICE).count(), 0);
    const loads = w.navigations;
    w.status = statusOf({ status: 'current', boot_id: 'boot-b', local_version: '2.0.0', prepared: null });
    await waitFor(() => w.navigations === loads + 1, 'the page reloads', 8000);
    await context.close();
  },
  async '"When idle" asks this engine and the linked ones'(browser) {
    const w = world({ servers: [{ id: 7, name: 'K01' }] });
    const { context, page } = await open(browser, w);
    await button(page, 'When idle').click();
    await waitFor(() => w.idle.includes('local') && w.idle.includes('7'), 'both engines were asked');
    assert.equal(w.applied, 0);
    await page.locator(NOTICE).waitFor({ state: 'detached' });
    await sleep(600);
    assert.equal(await page.locator(NOTICE).count(), 0);
    await context.close();
  },
  async '"Later" hides that version on every device, and a newer one shows it again'(browser) {
    const w = world();
    const first = await open(browser, w);
    await button(first.page, 'Later').click();
    await first.page.locator(NOTICE).waitFor({ state: 'detached' });
    await waitFor(() => w.pageKeys['update-later'] && w.pageKeys['update-later'].v['2.0.0'], 'the answer is in the shared page state');
    assert.equal(await first.page.locator('#h5-update[data-attention="true"]').count(), 1, 'the red dot still says so');
    const other = await open(browser, w);
    await sleep(900);
    assert.equal(await other.page.locator(NOTICE).count(), 0, 'a second device keeps quiet');
    w.status = statusOf({ remote_version: '2.1.0', prepared: prepared('2.1.0') });
    await other.page.locator(NOTICE).waitFor();
    assert.match(await other.page.locator(NOTICE).textContent(), /T-Agent 2\.1\.0 is ready/);
    await first.context.close();
    await other.context.close();
  },
  async 'a version that needs no restart asks nothing, installs by itself and then offers Refresh'(browser) {
    const w = world({ status: statusOf({ prepared: prepared('2.0.0', { restart_required: false }), restart_required: false }) });
    const { context, page } = await open(browser, w);
    await sleep(600);
    assert.equal(await page.locator(NOTICE).count(), 0, 'nothing to ask: the engine installs it');
    w.status = statusOf({ status: 'current', local_version: '2.0.0', prepared: null, restart_required: false });
    await button(page, 'Refresh').waitFor();
    assert.match(await page.locator('body').textContent(), /New features are ready[\s\S]*Refresh to use version 2\.0\.0\./);
    assert.equal(w.navigations, 1, 'a page in use is not reloaded by itself');
    await button(page, 'Later').click();
    await sleep(600);
    assert.equal(await button(page, 'Refresh').count(), 0, '"Later" keeps it closed');
    w.status = statusOf({ status: 'current', local_version: '2.1.0', remote_version: '2.1.0', prepared: null, restart_required: false });
    await button(page, 'Refresh').click();
    await waitFor(() => w.navigations === 2, 'Refresh loads the page again');
    await sleep(600);
    assert.equal(await button(page, 'Refresh').count(), 0, 'the new page is current');
    await context.close();
  },
  async 'coming back after a while loads the newer version once, unless the page is busy'(browser) {
    const w = world({ status: statusOf({ status: 'current', local_version: '1.0.0', prepared: null }) });
    const { context, page } = await open(browser, w);
    await sleep(400);
    const away = async ms => page.evaluate(wait => {
      let hidden = true;
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      document.dispatchEvent(new Event('visibilitychange'));
      const real = Date.now;
      const later = real() + wait;
      Date.now = () => later + (real() - real());
      hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
      setTimeout(() => { Date.now = real; }, 0);
    }, ms);
    w.status = statusOf({ status: 'current', local_version: '2.0.0', prepared: null, restart_required: false });
    await away(5000);
    await sleep(600);
    assert.equal(w.navigations, 1, 'a short look away reloads nothing');
    await away(120_000);
    await waitFor(() => w.navigations === 2, 'the return reloads');
    await sleep(600);
    await away(120_000);
    await sleep(600);
    assert.equal(w.navigations, 2, 'once');
    await context.close();
  },
  async 'a chunk that is gone after an update loads the newer page'(browser) {
    const w = world({ status: statusOf({ status: 'current', local_version: '1.0.0', prepared: null }) });
    const { context, page } = await open(browser, w);
    await sleep(400);
    await page.route(/\/js\/chunks\/screen-update\.js/, route => route.fulfill({ status: 404, body: '' }));
    w.status = statusOf({ status: 'current', local_version: '2.0.0', prepared: null, restart_required: false });
    await page.locator('#h5-update').click();
    await waitFor(() => w.navigations === 2, 'the failed chunk reloads the page');
    await context.close();
  },
  async 'the Update dialog: ready, downloading, the switch and the linked engine'(browser) {
    const w = world({ servers: [{ id: 7, name: 'K01' }] });
    const { context, page } = await open(browser, w);
    await page.locator(NOTICE).waitFor();
    await openDialog(page);
    await page.waitForFunction(() => /v2\.0\.0 is downloaded and ready\. Restart to use it\./.test((document.getElementById('h5-update-state') || {}).textContent || ''));
    assert.equal((await page.locator('#h5-update-now').textContent()).trim(), 'Restart now');
    await page.locator(NOTICE).waitFor({ state: 'detached' }); // not on top of the dialog
    await page.waitForFunction(() => ((document.querySelector('[data-engine="7"] .h5-update-linked-pill') || {}).textContent || '') === 'Ready to restart');
    assert.equal(await page.locator('[data-engine="7"] .h5-update-linked-pill').count(), 1, 'one chip');
    assert.doesNotMatch(await page.locator('[data-engine="7"]').textContent(), /Update available/);
    await page.locator('#h5-update-dismiss').click();
    await page.locator(NOTICE).waitFor();

    w.status = statusOf({ prepared: null, preparing: true });
    await openDialog(page);
    await page.waitForFunction(() => /Downloading v2\.0\.0 in the background/.test((document.getElementById('h5-update-downloading') || {}).textContent || ''));
    assert.equal((await page.locator('#h5-update-now').textContent()).trim(), 'Update now');
    assert.equal(await page.locator('#h5-update-now').isDisabled(), false);
    w.status = statusOf();
    await page.waitForFunction(() => /downloaded and ready/.test((document.getElementById('h5-update-state') || {}).textContent || ''), null, { timeout: 8000 });

    assert.equal(await page.locator('#h5-update-background').isChecked(), true);
    await page.locator('#h5-update-background').click();
    await waitFor(() => w.puts.length === 1 && w.puts[0].enabled === false, 'the switch is saved');
    await page.waitForFunction(() => /A new version is available/.test((document.getElementById('h5-update-state') || {}).textContent || ''));
    await context.close();
  },
  async 'the Update dialog in the ready and the preparing state: one story, in both languages and widths'(browser) {
    const RESTART = [/Sessions restart: agent conversations resume/, /\u4f1a\u8bdd\u4f1a\u91cd\u65b0\u542f\u52a8/];
    const INSTALLS = [/also installs dependencies/, /\u91cd\u542f\u65f6\u8fd8\u4f1a\u5b89\u88c5\u4f9d\u8d56/];
    const OLD = [/checks the Git workspace/, /\u5feb\u8fdb\u4ee3\u7801/];
    const READY = ['Downloaded, ready to restart', '\u5df2\u4e0b\u8f7d\uff0c\u7b49\u5f85\u91cd\u542f'];
    const COMING = ['Downloading in the background', '\u6b63\u5728\u540e\u53f0\u4e0b\u8f7d'];
    for (const [language, zh] of [[0, false], [1, true]]) {
      for (const phone of [false, true]) {
        const w = world({ servers: [{ id: 7, name: 'K01' }], status: statusOf({ prepared: prepared('2.0.0', { deps: 'none' }) }) });
        const { context, page } = await open(browser, w, { phone, zh });
        const name = `${zh ? 'zh-' : ''}${phone ? 390 : 1440}`;
        const text = id => page.locator(id).textContent();
        const statusIs = expected => page.waitForFunction(value => (document.getElementById('h5-update-status') || {}).textContent === value, expected, { timeout: 8000 });
        await page.locator(NOTICE).waitFor();
        await openDialog(page);
        await statusIs(READY[language]);
        assert.match(await text('#h5-update-warning'), RESTART[language]);
        assert.doesNotMatch(await text('#h5-update-warning'), INSTALLS[language]);
        assert.doesNotMatch(await text('#h5-update-body'), OLD[language]);
        // The primary action is a text button of the size of the others; the round shade on it in a picture is MUI's focus ripple.
        await page.waitForFunction(() => document.activeElement && ['h5-update-now', 'h5-update-all'].includes(document.activeElement.id));
        const sizes = await page.evaluate(() => ['h5-update-dismiss', 'h5-update-now'].map(id => { const node = document.getElementById(id); return [node.getBoundingClientRect().height, node.className.includes('MuiButton-text')]; }));
        assert.deepEqual(sizes[1], sizes[0], 'the same variant and height as Close');
        await page.evaluate(() => document.activeElement.blur());
        await page.waitForFunction(() => document.querySelectorAll('.h5-update-linked-pill').length === 2);
        assert.deepEqual(await page.locator('.h5-update-linked-pill').allTextContents(), Array(2).fill(['Ready to restart', '\u53ef\u4ee5\u91cd\u542f'][language]));
        await shot(page, `dialog-ready-${name}`);
        // The content scrolls and the actions row stays: nothing lies under the buttons, and the last engine can be brought above them.
        const layout = () => page.evaluate(() => {
          const content = document.getElementById('h5-update-body');
          const actions = document.getElementById('h5-update-dismiss').parentElement.getBoundingClientRect();
          const last = [...document.querySelectorAll('.h5-update-linked-row')].at(-1).getBoundingClientRect();
          return { overflow: getComputedStyle(content).overflowY, contentBottom: content.getBoundingClientRect().bottom, actionsTop: actions.top, actionsBottom: actions.bottom, lastBottom: last.bottom, height: innerHeight };
        });
        const before = await layout();
        await page.evaluate(() => { const content = document.getElementById('h5-update-body'); content.scrollTop = content.scrollHeight; });
        const after = await layout();
        assert.equal(before.overflow, 'auto');
        assert.ok(before.contentBottom <= before.actionsTop + 0.5 && before.actionsBottom <= before.height, JSON.stringify(before));
        assert.equal(after.actionsTop, before.actionsTop, 'the actions row stays');
        assert.ok(after.lastBottom <= after.actionsTop + 0.5, JSON.stringify(after));
        if (phone) await shot(page, `dialog-ready-end-${name}`);
        await page.locator('#h5-update-dismiss').click();

        w.status = statusOf({ prepared: prepared('2.0.0', { deps: 'skipped' }) });
        await openDialog(page);
        await page.waitForFunction(() => document.querySelector('#h5-update-warning span'));
        assert.match(await text('#h5-update-warning'), INSTALLS[language]);
        await page.locator('#h5-update-dismiss').click();

        w.status = statusOf({ prepared: null, preparing: true });
        await openDialog(page);
        await statusIs(COMING[language]);
        assert.match(await text('#h5-update-warning'), OLD[language]);
        await page.waitForFunction(() => document.activeElement && document.activeElement.id.startsWith('h5-update-'));
        await page.evaluate(() => document.activeElement.blur());
        await shot(page, `dialog-preparing-${name}`);
        w.status = statusOf();
        await statusIs(READY[language]);
        await context.close();
      }
    }
  },
  async 'a phone shows the banner with its choices at once'(browser) {
    const w = world();
    const { context, page } = await open(browser, w, { phone: true });
    await page.locator(NOTICE).waitFor();
    for (const label of ['Restart now', 'When idle', 'Later']) await button(page, label).waitFor();
    const heights = await page.locator('.h5-notice-action-button').evaluateAll(list => list.map(node => node.getBoundingClientRect().height));
    assert.ok(heights.every(height => height >= 44), `touch targets: ${heights}`);
    await shot(page, 'notice-390');
    await openDialog(page);
    await page.locator('#h5-update-versions').waitFor();
    await page.locator('#h5-update-dismiss').tap();
    await button(page, 'Later').tap();
    await page.locator(NOTICE).waitFor({ state: 'detached' });
    await context.close();
  },
  async 'the Chinese interface'(browser) {
    for (const phone of [false, true]) {
      const w = world();
      const { context, page } = await open(browser, w, { phone, zh: true });
      await page.locator(NOTICE).waitFor();
      assert.match(await page.locator(NOTICE).textContent(), /T-Agent 2\.0\.0 \u5df2\u51c6\u5907\u597d.*\u91cd\u542f\u540e\u751f\u6548/s);
      assert.match((await page.locator('.h5-notice-action-button').allTextContents()).join('|'), /\u7acb\u5373\u91cd\u542f\|\u7a7a\u95f2\u65f6\u91cd\u542f\|\u7a0d\u540e/);
      await shot(page, `notice-zh-${phone ? 390 : 1440}`);
      await openDialog(page);
      await page.waitForFunction(() => /v2\.0\.0 \u5df2\u4e0b\u8f7d\u5b8c\u6210\uff0c\u91cd\u542f\u540e\u751f\u6548\u3002/.test((document.getElementById('h5-update-state') || {}).textContent || ''));
      assert.match(await page.locator('#h5-update-body').textContent(), /\u5728\u540e\u53f0\u66f4\u65b0/);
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
  console.log('Updates downloaded in the background passed.');
})().catch(error => { console.error(error); process.exit(1); });
