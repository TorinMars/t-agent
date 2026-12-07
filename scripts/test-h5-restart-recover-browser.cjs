// An open page recovers by itself after the service restarts, and the page opens the most recent session of all devices at start
// (public/js/h5.js "Recovery after a service restart" and "Which session opens at start", public/js/restart-recover.js; docs/design/terminals.md
// "Sessions after a service restart", docs/design/shared-page-state.md "Which session opens at start"). Chromium at phone size, mocked sockets and a fake
// server that "restarts": every /api request is refused while it is down, then it answers with a new `boot_id`; the sockets close with 1006 or 1000.
// Part 1: a lost page reconnects within the polling time (not the 15 s backoff) with no tap, the shown terminal and the warm one, and its task list is
// fresh; a terminal closed with 1000 comes back after the boot id changed, not when the boot id is the same, not one the person deleted; a hidden tab
// does not poll and tries at once when shown. Part 3: a fresh page opens the top of the shared Recent list although the browser's own keys name another
// session; falls back when that session is gone or its engine is offline; obeys ?openTerminal=; switches once when the server's list differs and never
// after a keypress; a column pane keeps its own session.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const T = '11111111-1111-4111-8111-111111111111';
const K = '22222222-2222-4222-8222-222222222222';
const GROUPS = [{ key: 'doing', name: 'In progress', sort_order: 1 }];
const pageErrors = [];

function newWorld(extra = {}) {
  return {
    up: true, boot: 'B1', versionHits: 0, remoteDown: false, holdState: null, stateReads: 0,
    tasks: [{ id: 1, title: 'Alpha', status: 'doing' }, { id: 2, title: 'Beta', status: 'doing' }],
    terminals: { 1: [{ terminal_id: 'a', title: 'Alpha one' }, { terminal_id: 'a2', title: 'Alpha two' }], 2: [{ terminal_id: 'b', title: 'Beta one' }, { terminal_id: 'c', title: 'Beta two' }] },
    remoteTasks: [{ id: 5, title: 'Remote task', status: 'doing' }], remoteTerminals: { 5: [{ terminal_id: 'k1', title: 'Remote shell' }] },
    remote: false, recent: null, deleted: [],
    ...extra,
  };
}
const entry = (instance, task, terminal, used) => ({ instance, task: String(task), terminal, title: terminal, agent: null, used });
const cacheOf = recent => JSON.stringify({ v: 1, state: { recent, keys: {} }, pending: { recent: {}, keys: {} }, imports: { recent: {}, keys: {} }, local: {}, sources: [{ key: 'local', instanceId: T }, { key: 'remote:7', instanceId: K }], supported: true });

async function openPage(browser, world, { url = '/h5', seed = null, cache = null } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(([values, cached]) => {
    window.sockets = [];
    window.__ws = { up: true, boot: 'B1' };
    window.__vis = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__vis });
    window.WebSocket = class {
      constructor(address) {
        this.url = address; this.readyState = 0; window.sockets.push(this);
        setTimeout(() => {
          if (!window.__ws.up) { this.readyState = 3; this.onclose?.({ code: 1006 }); return; }
          this.readyState = 1; this.onopen?.();
          this.onmessage?.({ data: JSON.stringify({ type: 'history', data: '$ ', cols: 60, rows: 20, boot_id: window.__ws.boot }) });
        }, 0);
      }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    window.closeAll = code => { for (const socket of window.sockets) if (socket.readyState === 1) { socket.readyState = 3; socket.onclose?.({ code }); } };
    if (!localStorage.getItem('seeded')) {
      localStorage.setItem('seeded', '1');
      for (const [key, value] of Object.entries(values || {})) localStorage.setItem(key, value);
      if (cached) localStorage.setItem('ta-page-state', cached);
      localStorage.setItem('ta-page-state-imported', JSON.stringify(['keys', 'codec', 'recent']));
    }
  }, [seed, cache]);
  await page.route(`${ORIGIN}/**`, async route => {
    const u = new URL(route.request().url());
    const p = u.pathname;
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/host') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><iframe id="f" src="/h5?pane=a1" style="width:360px;height:700px"></iframe>' });
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', p)) });
    if (!p.startsWith('/api/')) return route.fulfill({ status: 404, body: '' });
    if (!world.up) return route.abort('connectionrefused');
    if (p === '/api/system/version') { world.versionHits += 1; return json({ engine_name: 'T01', instance_id: T, boot_id: world.boot }); }
    if (p === '/api/page-state') {
      if (!world.recent) return json({ error: 'not mocked' }, 404);
      if (method === 'GET') { world.stateReads += 1; if (world.holdState) await world.holdState; }
      return json({ instance_id: T, version: 1, recent: world.recent, keys: {}, peers: [] });
    }
    if (p === '/api/remote-servers') return json(world.remote ? [{ id: 7, name: 'K01', status: 'online', base_url: 'http://10.0.0.7:14002', enabled: true, instance_id: K }] : []);
    if (p === '/api/tasks' && method === 'GET') return json(world.tasks);
    // The scheduled tasks bound to what is deleted (docs/design/attention-prompt-schedules.md): none here.
    if (/\/attention\/bound$/.test(p)) return json({ items: [] });
    if (p === '/api/task-groups' || p === '/api/remote-servers/7/task-groups') return json(GROUPS);
    if (p === '/api/remote-servers/7/tasks') return world.remoteDown ? json({ error: 'offline' }, 502) : json(world.remoteTasks);
    if (p === '/api/remote-servers/7/info') return world.remoteDown ? json({ error: 'offline' }, 502) : json({ capabilities: [] });
    const rt = p.match(/^\/api\/remote-servers\/7\/tasks\/(\d+)\/terminals$/);
    if (rt) return world.remoteDown ? json({ error: 'offline' }, 502) : json(world.remoteTerminals[rt[1]] || []);
    const list = p.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (list && method === 'GET') return json((world.terminals[list[1]] || []).filter(row => !world.deleted.includes(row.terminal_id)));
    if (/\/terminal\/control$/.test(p)) { world.deleted.push(JSON.parse(route.request().postData() || '{}').terminal_id); return json({ success: true }); }
    if (/terminal-activity$/.test(p) || /terminal-subagents$/.test(p)) return json({});
    if (/\/terminal\/ack$/.test(p)) return json({ success: true });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}${url}`);
  return { context, page };
}

async function setServer(page, world, { up, boot }) {
  if (up !== undefined) world.up = up;
  if (boot !== undefined) world.boot = boot;
  await page.evaluate(state => { window.__ws.up = state.up; window.__ws.boot = state.boot; }, { up: world.up, boot: world.boot });
}
const shown = page => page.evaluate(() => { const el = document.querySelector('.h5-xterm:not([hidden])'); return el ? `${el.dataset.taskId}|${el.dataset.terminalId}` : null; });
const waitShown = (page, want, timeout = 15000) => page.waitForFunction(w => { const el = document.querySelector('.h5-xterm:not([hidden])'); return el && `${el.dataset.taskId}|${el.dataset.terminalId}` === w; }, want, { timeout });
const socketsOf = (page, terminal) => page.evaluate(id => window.sockets.filter(socket => new URL(socket.url).searchParams.get('terminalId') === id).map(socket => socket.readyState), terminal);
const openTerminal = async (page, ref, id, want) => { await page.evaluate(([r, t]) => window.H5UI.actions.openRow(r, { kind: 'terminal', id: t }), [ref, id]); await waitShown(page, want); };
async function until(check, label, ms = 10000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${label} (${JSON.stringify(await check())})`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// Two terminals of one task open (the second shown, the first warm), connected with boot B1.
async function twoTerminals(browser, world) {
  const { context, page } = await openPage(browser, world);
  await page.waitForFunction(() => (window.H5UI.get().taskList.tasks || []).length === 2, null, { timeout: 15000 });
  await openTerminal(page, 'local|1', 'a', '1|a');
  await openTerminal(page, 'local|1', 'a2', '1|a2');
  await until(async () => (await socketsOf(page, 'a')).join() === '1' && (await socketsOf(page, 'a2')).join() === '1', 'both connected');
  return { context, page };
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ── Part 1a: the sockets drop (1006), the service is away 10 s, and comes back as a new process: back within the polling time, long before the backoff ──
    {
      const world = newWorld();
      const { context, page } = await twoTerminals(browser, world);
      await setServer(page, world, { up: false });
      await page.evaluate(() => window.closeAll(1006));
      await page.locator('#h5-lost-banner').waitFor();
      await wait(10000); // the backoff is at 8 s by now: its next try would be at 15 s
      world.tasks = [...world.tasks, { id: 3, title: 'Gamma', status: 'doing' }];
      world.boot = 'B2';
      const upAt = Date.now();
      await setServer(page, world, { up: true, boot: 'B2' });
      await until(async () => (await socketsOf(page, 'a2')).at(-1) === 1, 'the shown terminal is connected again', 6000);
      await until(async () => (await socketsOf(page, 'a')).at(-1) === 1, 'the warm terminal is connected again', 6000);
      assert.ok(Date.now() - upAt < 6000, 'back within the polling time, not after the backoff');
      assert.equal(await page.locator('#h5-lost-banner').count(), 0, 'the banner is gone');
      await until(() => page.evaluate(() => (window.H5UI.get().taskList.tasks || []).some(task => task.title === 'Gamma')), 'the task list is fresh');
      console.log(`part 1a: reconnected ${Date.now() - upAt} ms after the service came back`);
      await context.close();
    }

    // ── Part 1b: closed with 1000 during the shutdown: both come back after the boot id changed ──
    {
      const world = newWorld();
      const { context, page } = await twoTerminals(browser, world);
      await setServer(page, world, { up: false });
      await page.evaluate(() => window.closeAll(1000));
      await page.locator('#h5-lost-banner').waitFor();
      await wait(3000);
      await setServer(page, world, { up: true, boot: 'B2' });
      await until(async () => (await socketsOf(page, 'a2')).at(-1) === 1 && (await socketsOf(page, 'a')).at(-1) === 1, 'both 1000-closed terminals are back after the restart', 8000);
      assert.equal(await page.locator('#h5-lost-banner').count(), 0);
      await context.close();
    }

    // ── Part 1c: closed with 1000 and the same boot id (the shell exited, no restart): it stays closed ──
    {
      const world = newWorld();
      const { context, page } = await twoTerminals(browser, world);
      await page.evaluate(() => window.closeAll(1000));
      await page.locator('#h5-lost-banner').waitFor();
      assert.equal((await page.locator('#h5-lost-banner').innerText()).includes('Disconnected.'), true);
      const before = await page.evaluate(() => window.sockets.length);
      await wait(6000);
      assert.equal(await page.evaluate(() => window.sockets.length), before, 'no reconnect without a restart');
      assert.ok(world.versionHits > 0, 'it asked the service');
      await context.close();
    }

    // ── Part 1d: a terminal the person deleted does not come back; the other one does ──
    {
      const world = newWorld();
      const { context, page } = await twoTerminals(browser, world);
      await page.locator('#h5-open-tasks').tap();
      await page.locator('#h5-tasks .h5-terminal-row[data-session="a"] .h5-terminal-more').tap();
      await page.locator('#h5-session-menu [role="menuitem"]', { hasText: 'Delete session' }).tap();
      const confirm = page.getByRole('button', { name: 'Delete', exact: true });
      if (await confirm.count()) await confirm.first().tap();
      await until(() => world.deleted.includes('a'), 'the delete reached the server');
      await until(async () => (await socketsOf(page, 'a')).join() === '3', 'its view is closed');
      await page.keyboard.press('Escape');
      await setServer(page, world, { up: false });
      await page.evaluate(() => window.closeAll(1000));
      await wait(2500);
      await setServer(page, world, { up: true, boot: 'B2' });
      await until(async () => (await socketsOf(page, 'a2')).at(-1) === 1, 'the other terminal is back', 8000);
      await wait(2500);
      assert.deepEqual(await socketsOf(page, 'a'), [3], 'the deleted terminal never reconnects');
      await context.close();
    }

    // ── Part 1e: a hidden tab does not ask; shown again it asks at once and brings the warm terminal back too ──
    {
      const world = newWorld();
      const { context, page } = await twoTerminals(browser, world);
      await setServer(page, world, { up: false });
      await page.evaluate(() => window.closeAll(1006));
      await page.evaluate(() => { window.__vis = 'hidden'; document.dispatchEvent(new Event('visibilitychange')); });
      const hits = world.versionHits;
      await wait(5000);
      assert.equal(world.versionHits, hits, 'a hidden tab does not poll');
      await setServer(page, world, { up: true, boot: 'B2' });
      await page.evaluate(() => { window.__vis = 'visible'; document.dispatchEvent(new Event('visibilitychange')); });
      await until(() => world.versionHits > hits, 'it asked at once when shown', 3000);
      await until(async () => (await socketsOf(page, 'a')).at(-1) === 1 && (await socketsOf(page, 'a2')).at(-1) === 1, 'both are back', 5000);
      await context.close();
    }

    // ── Part 3: the session opened at start ──
    const now = Date.now();
    const recentTop = [entry(T, 1, 'a', now), entry(T, 2, 'b', now - 1000)]; // the session looked at last anywhere: task 1, terminal a
    const own = { 'h5-task:local': '2', 'h5-terminal:local:2': 'b' }; // what this window showed last: task 2, terminal b

    // 3a: the top of the shared Recent list although this browser's own keys name another session; no socket for the other one; the keys stay as written.
    {
      const world = newWorld({ recent: recentTop });
      const { context, page } = await openPage(browser, world, { seed: own, cache: cacheOf(recentTop) });
      await waitShown(page, '1|a');
      assert.deepEqual(await page.evaluate(() => window.sockets.map(socket => new URL(socket.url).searchParams.get('terminalId'))), ['a'], 'the early socket is the top session\'s');
      assert.equal(await page.evaluate(() => localStorage.getItem('h5-task:local')), '1', 'the browser keys follow what is shown');
      await context.close();
    }
    // 3b: the top session's task is gone: the next one in the list.
    {
      const world = newWorld({ tasks: [{ id: 2, title: 'Beta', status: 'doing' }], recent: recentTop });
      const { context, page } = await openPage(browser, world, { seed: { 'h5-task:local': '2', 'h5-terminal:local:2': 'c' }, cache: cacheOf(recentTop) });
      await waitShown(page, '2|b');
      await context.close();
    }
    // 3c: the top session is on an engine that is offline: the next one that is reachable; and nothing of the list exists: this window's own session.
    {
      const world = newWorld({ remote: true, remoteDown: true, recent: [entry(K, 5, 'k1', now), ...recentTop] });
      const { context, page } = await openPage(browser, world, { seed: own, cache: cacheOf(world.recent) });
      await waitShown(page, '1|a');
      await context.close();
      const gone = newWorld({ recent: [entry(T, 9, 'zz', now)] });
      const second = await openPage(browser, gone, { seed: own, cache: cacheOf(gone.recent) });
      await waitShown(second.page, '2|b');
      await second.context.close();
    }
    // 3d: a ?openTerminal= link wins over the list.
    {
      const world = newWorld({ recent: recentTop });
      const { context, page } = await openPage(browser, world, { url: '/h5?openTerminal=local:2:c', seed: own, cache: cacheOf(recentTop) });
      await waitShown(page, '2|c');
      await wait(7000);
      assert.equal(await shown(page), '2|c', 'the page never moves away from a link');
      await context.close();
    }
    // 3e: the server's list differs from the cached copy: one switch; a later change of the list moves nothing.
    {
      const serverTop = [entry(T, 2, 'c', now + 5000), ...recentTop];
      const world = newWorld({ recent: serverTop });
      const { context, page } = await openPage(browser, world, { seed: own, cache: cacheOf(recentTop) });
      await waitShown(page, '2|c');
      world.recent = [entry(T, 1, 'a2', now + 9000), ...serverTop];
      await page.evaluate(() => window.TAPageState.load());
      await wait(1500);
      assert.equal(await shown(page), '2|c', 'it switched once and never jumps after that');
      await context.close();
    }
    // 3f: no cached copy at all (a new browser): the server's first entry is opened when it answers.
    {
      const world = newWorld({ recent: recentTop });
      const { context, page } = await openPage(browser, world);
      await waitShown(page, '1|a');
      await context.close();
    }
    // 3g: a key pressed before the server answers: the page stays where it is.
    {
      const serverTop = [entry(T, 2, 'c', now + 5000), ...recentTop];
      const world = newWorld({ recent: serverTop });
      let release;
      world.holdState = new Promise(resolve => { release = resolve; });
      const { context, page } = await openPage(browser, world, { seed: own, cache: cacheOf(recentTop) });
      await waitShown(page, '1|a');
      await page.keyboard.press('Shift');
      release();
      await until(() => world.stateReads > 0, 'the server answered');
      await wait(2500);
      assert.equal(await shown(page), '1|a', 'a keypress ends the one switch');
      await context.close();
    }
    // 3h: a column pane keeps its own session.
    {
      const world = newWorld({ recent: recentTop });
      const { context, page } = await openPage(browser, world, { url: '/host', seed: { 'pane:a1:h5-task:local': '2', 'pane:a1:h5-terminal:local:2': 'c' }, cache: cacheOf(recentTop) });
      const frame = await until(() => page.frames().find(item => item.url().endsWith('/h5?pane=a1')), 'the pane frame');
      await frame.waitForFunction(() => { const el = document.querySelector('.h5-xterm:not([hidden])'); return el && el.dataset.taskId === '2' && el.dataset.terminalId === 'c'; }, null, { timeout: 15000 });
      await wait(7000);
      assert.equal(await frame.evaluate(() => document.querySelector('.h5-xterm:not([hidden])').dataset.terminalId), 'c');
      await context.close();
    }

    assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join(' | ')}`);
    console.log('test-h5-restart-recover-browser: ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
