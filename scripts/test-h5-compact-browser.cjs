// The compact layout of a computer ("The compact layout" in docs/design/page-navigation.md and page-task-list.md) and the page's side of the Mac
// app's merged title bar ("The merged title bar" in docs/design/mac-app.md), in real Chromium with mocked servers:
// - a computer (1440x900, pointer): the 40px header with 32px buttons, the 48px rail with icons only (their names as tooltips), the 304px list; a task's
//   line is a band that sticks while its sessions scroll, the selected session keeps its look, a closed task still shows that a session waits, "+" and
//   "..." take the place of the tag and the square under the pointer, the state words are whole; the Recent tab's short times, the task's name only where
//   it fits, no caption line and "Clear list" in the list options;
// - touch input mode on the wide layout (a tablet): the sizes and the rows of before;
// - data-window-chrome="merged" with the app's two variables: nothing clickable and no text under the window buttons, with the list shown, folded and
//   with every app's panel open; the drag areas; width 0 (full screen) gives the layout without the attribute.
// H5_SHOT_DIR=<dir> saves screenshots there.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';

const TASKS = [
  { id: 1, title: 'A task with a rather long name that the band cuts', status: 'doing' },
  { id: 2, title: 'Release train', status: 'doing' },
  { id: 3, title: 'Closed with a waiting session', status: 'doing' },
  { id: 4, title: 'Filler', status: 'doing' },
];
const shell = (terminal_id, title, agent) => ({ terminal_id, title, ...(agent ? { agent } : {}) });
const TERMINALS = {
  1: [shell('a', 'Compact list design', 'claude'), shell('b', 'Session state border and the running look of a very long session name', 'claude'), shell('d', 'dev server')],
  2: [shell('f', 'Merge and release every engine there is, one after the other', 'claude')],
  3: [shell('g', 'Backfill the ledger', 'claude')],
  4: Array.from({ length: 24 }, (_, index) => shell(`x${index}`, `Shell ${index}`)),
};
const REMOTE_TASKS = [{ id: 5, title: 'Build server', status: 'doing' }];
const REMOTE_TERMINALS = { 5: [shell('k1', 'Build shell')] };
const ACTIVITY = { 1: { b: 'running' }, 2: { f: 'done' }, 3: { g: 'done' } };

async function openPage(browser, viewport, { touch = false } = {}) {
  const context = await browser.newContext({ viewport, ...(touch ? { hasTouch: true } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.FakeSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); this.onmessage?.({ data: JSON.stringify({ type: 'history', data: '$ ', cols: 60, rows: 20 }) }); }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.FakeSocket.OPEN = 1;
    window.FakeSocket.CONNECTING = 0;
    window.WebSocket = window.FakeSocket;
  });
  await page.route(`${ORIGIN}/**`, route => {
    const p = new URL(route.request().url()).pathname;
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', p)) });
    if (p === '/api/remote-servers') return json([{ id: 7, name: 'K01', status: 'online', base_url: 'http://10.0.0.7:14002', enabled: true, instance_id: '22222222-2222-4222-8222-222222222222' }]);
    if (p === '/api/system/version') return json({ app_version: '2.300.0', boot_id: 'b1', engine_name: 'MacBook', instance_id: '11111111-1111-4111-8111-111111111111' });
    if (p === '/api/task-order') return json({ order: [], updated_at: 1 });
    if (p === '/api/tasks' && method === 'GET') return json(TASKS);
    if (p === '/api/remote-servers/7/tasks' && method === 'GET') return json(REMOTE_TASKS);
    if (/task-groups$/.test(p)) return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (p === '/api/tasks/terminal-activity') return json(ACTIVITY);
    if (p === '/api/remote-servers/7/terminal-activity') return json({});
    if (/terminal-subagents$/.test(p)) return json({});
    if (/\/terminal\/ack$/.test(p)) return json({ success: true });
    const local = p.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (local && method === 'GET') return json(TERMINALS[local[1]] || []);
    const remote = p.match(/^\/api\/remote-servers\/7\/tasks\/(\d+)\/terminals$/);
    if (remote && method === 'GET') return json(REMOTE_TERMINALS[remote[1]] || []);
    if (p === '/api/remote-servers/7/info') return json({ capabilities: [] });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => (window.H5UI?.get().taskList.tasks || []).length === 5, null, { timeout: 20000 });
  return { context, page, errors };
}

// The sessions of Release train, Build server and the shown task are visited (the Recent list), the third task is left closed, the others open.
async function seed(page) {
  for (const [ref, id] of [['remote:7|5', 'k1'], ['local|2', 'f'], ['local|1', 'd'], ['local|1', 'a']]) {
    await page.evaluate(([r, i]) => window.H5UI.actions.openRow(r, { kind: 'terminal', id: i }), [ref, id]);
    await page.waitForFunction(i => document.querySelector('.h5-xterm:not([hidden])')?.dataset.terminalId === i, id);
  }
  await page.evaluate(() => {
    const ui = window.H5UI;
    for (const task of ui.get().taskList.tasks) if (task.expanded !== (task.ref !== 'local|3')) ui.actions.toggleTask(task.ref);
  });
  await page.waitForFunction(() => document.querySelectorAll('#h5-task-list .h5-terminal-row').length > 25);
  await page.mouse.move(900, 600);
}

const box = (page, selector) => page.evaluate(s => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }, selector);
const styleOf = (page, selector, name) => page.evaluate(([s, n]) => getComputedStyle(document.querySelector(s))[n], [selector, name]);
const head = ref => `.h5-task[data-ref="${ref}"] > .h5-task-head`;
const shot = (page, name) => (SHOTS ? page.screenshot({ path: path.join(SHOTS, name) }) : null);

// What the pointer would meet in the window buttons' area (81 x 40 from the top left): a control or text there is a fault.
const underButtons = page => page.evaluate(() => {
  const found = new Set();
  const controls = 'button, a[href], input, select, textarea, label, summary, [role="button"], [role="tab"], [role="menuitem"], [draggable="true"]';
  for (let x = 1; x < 81; x += 4) {
    for (let y = 1; y < 40; y += 3) {
      const node = document.elementFromPoint(x, y);
      if (!node) continue;
      const control = node.closest(controls);
      if (control) found.add(`control ${control.id || control.className}`);
      for (const child of node.childNodes) {
        if (child.nodeType !== 3 || !child.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(child);
        for (const rect of range.getClientRects()) if (rect.left < 81 && rect.top < 40 && rect.width && getComputedStyle(node).visibility !== 'hidden' && Number(getComputedStyle(node).opacity)) found.add(`text ${child.textContent.trim()}`);
      }
    }
  }
  return [...found];
});
const merge = (page, width = 81) => page.evaluate(w => {
  const root = document.documentElement;
  root.setAttribute('data-window-chrome', 'merged');
  root.style.setProperty('--ta-window-buttons-width', `${w}px`);
  root.style.setProperty('--ta-window-top-row', '40px');
}, width);
const places = page => page.evaluate(() => ['#h5-tasks-title', '#h5-sidebar-toggle', '#h5-add-task', '#h5-columns-nav .h5-nav-item', '#h5-tab-tasks', '.h5-header'].map(s => {
  const r = document.querySelector(s)?.getBoundingClientRect();
  return r ? [s, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] : [s];
}));

(async () => {
  assert.match(fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8'), /<head>[\s\S]*<meta name="ta-window-chrome" content="merged">[\s\S]*<\/head>/, 'the served page has the mark');
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ── A computer ──
    {
      const { context, page, errors } = await openPage(browser, { width: 1440, height: 900 });
      await seed(page);
      assert.equal((await box(page, '.h5-header')).height, 40, 'the header');
      for (const id of ['#h5-sidebar-toggle', '#h5-header-new-session', '#h5-search']) assert.deepEqual([(await box(page, id)).width, (await box(page, id)).height], [32, 32], id);
      assert.equal((await box(page, '#h5-columns-nav')).width, 48, 'the rail');
      assert.equal((await box(page, '#h5-tasks')).x, 48);
      assert.equal((await box(page, '#h5-tasks')).width, 304, 'the list');
      assert.equal((await box(page, '#h5-app')).x, 352);
      const items = await page.evaluate(() => [...document.querySelectorAll('#h5-columns-nav .h5-nav-item:not(#h5-nav-settings)')].map(item => ({
        width: item.getBoundingClientRect().width, height: item.getBoundingClientRect().height, label: getComputedStyle(item.querySelector('.h5-nav-label')).display,
        name: item.getAttribute('aria-label'), title: item.title,
      })));
      assert.ok(items.length >= 8, 'destinations, apps and Apps');
      for (const item of items) {
        assert.deepEqual([item.width, item.height, item.label], [48, 40, 'none'], `a rail item with its icon only: ${item.name}`);
        assert.ok(item.title && item.name.startsWith(item.title), `its name is the tooltip: ${JSON.stringify(item)}`);
      }
      assert.equal((await box(page, '#h5-nav-settings')).height, 40);
      assert.equal((await box(page, '#h5-task-search-input')).height, 32, 'the search field');

      // The band: the whole width of the list, sticky, a chevron and no tile, the tag at the right.
      const first = await box(page, head('local|1'));
      assert.deepEqual([first.x, first.width, first.height], [48, 303, 32], 'the band lies across the list');
      assert.equal(await styleOf(page, head('local|1'), 'position'), 'sticky');
      assert.equal(await styleOf(page, head('local|1'), 'backgroundColor'), 'rgb(30, 30, 30)');
      assert.ok((await box(page, `${head('local|1')} .h5-device-tag`)).x > (await box(page, `${head('local|1')} .h5-task-title`)).x, 'the tag is at the right');
      assert.equal(await page.locator(`${head('local|1')} .h5-task-chevron`).count(), 1);
      // The selected session keeps the selected look: the tint and the bar, over the plain background.
      const selected = '.h5-terminal-row:has([aria-current="true"])';
      assert.match(await styleOf(page, selected, 'backgroundColor'), /rgba\(144, 202, 249, 0\.12\)/);
      assert.match(await styleOf(page, selected, 'boxShadow'), /inset/);
      // A closed task still says that a session of it waits.
      assert.equal(await page.locator(`${head('local|3')} .h5-task-state[data-state="waiting"]`).isVisible(), true);
      assert.equal(await page.locator('.h5-task[data-ref="local|3"] .h5-terminal-row').count(), 0);
      // The state words are whole, the session's name is cut instead.
      const words = await page.evaluate(() => [...document.querySelectorAll('.h5-terminal-state')].map(node => ({ text: node.textContent, cut: node.scrollWidth > node.clientWidth })));
      assert.deepEqual(words.map(item => item.text).sort(), ['Needs you', 'Running']);
      assert.ok(words.every(item => !item.cut), JSON.stringify(words));
      await shot(page, 'compact-by-task.png');
      // Under the pointer "+" and "..." stand where the tag and the square were.
      const shown = () => page.evaluate(s => ({
        acts: getComputedStyle(document.querySelector(`${s} .h5-task-acts`)).opacity, tag: getComputedStyle(document.querySelector(`${s} .h5-task-tag`)).opacity,
        slot: getComputedStyle(document.querySelector(`${s} .h5-task-slot`)).opacity,
      }), head('local|2'));
      assert.deepEqual(await shown(), { acts: '0', tag: '1', slot: '1' });
      await page.locator(head('local|2')).hover();
      assert.deepEqual(await shown(), { acts: '1', tag: '0', slot: '0' });
      await page.mouse.move(900, 600);
      // The keyboard grip (the tag) stays visible while it has the focus.
      await page.locator(`${head('local|2')} button.h5-task-tag`).focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      assert.deepEqual(await shown(), { acts: '0', tag: '1', slot: '1' });
      await page.evaluate(() => document.activeElement.blur());
      // Sticky: scrolled into the long task, its band is at the top of the list and its sessions pass under it.
      await page.evaluate(() => { const list = document.getElementById('h5-task-list'); const group = document.querySelector('.h5-task[data-ref="local|4"]'); list.scrollTop += group.getBoundingClientRect().top - list.getBoundingClientRect().top + 200; });
      const top = (await box(page, '#h5-task-list')).y;
      assert.ok(Math.abs((await box(page, head('local|4'))).y - top) < 1, 'the band stays at the top while its sessions scroll');
      await shot(page, 'compact-scrolled.png');

      // The Recent tab: no caption line, short times in a 30px column, the task's name only where about five characters fit.
      await page.locator('#h5-tab-recent').click();
      await page.locator('.h5-recent-row').first().waitFor();
      assert.equal(await page.locator('#h5-recent-caption, #h5-recent-list #h5-recent-clear').count(), 0);
      await page.evaluate(() => {
        const ages = [0, 90e3, 10 * 3600e3 + 1000, 26 * 3600e3];
        window.H5UI.set({ recent: window.H5UI.get().recent.map((entry, index) => ({ ...entry, lastUsed: Date.now() - ages[index] })) });
      });
      await page.waitForFunction(() => [...document.querySelectorAll('.h5-recent-when')].some(node => node.textContent === '10h'));
      const rows = await page.evaluate(() => [...document.querySelectorAll('.h5-recent-row')].map(row => {
        const task = row.querySelector('.h5-recent-task');
        const slot = task?.parentElement.getBoundingClientRect();
        const rect = task?.getBoundingClientRect();
        return { when: row.querySelector('.h5-recent-when').textContent, width: row.querySelector('.h5-recent-when').getBoundingClientRect().width, height: row.getBoundingClientRect().height,
          task: task ? (rect.top < slot.bottom - 1 ? Math.round(rect.width) : 0) : null, name: row.querySelector('.h5-recent-name').textContent };
      }));
      assert.deepEqual(rows.map(row => row.when), ['now', '1m', '10h', '1d']);
      assert.ok(rows.every(row => row.width === 30 && row.height === 32), JSON.stringify(rows));
      assert.ok(rows.every(row => row.task === null || row.task === 0 || row.task >= 34), `a task's name is drawn with room to say something or not at all: ${JSON.stringify(rows)}`);
      assert.equal(rows.find(row => row.name.startsWith('Merge and release')).task, 0, 'a long session name leaves no room: the task is left out');
      assert.ok(rows.find(row => row.name === 'dev server').task >= 34);
      await shot(page, 'compact-recent.png');
      await page.locator('#h5-task-list-more').click();
      await page.locator('#h5-task-list-menu #h5-recent-clear').click();
      await page.waitForFunction(() => document.querySelectorAll('.h5-recent-row').length === 1);
      await page.locator('#h5-tab-tasks').click();
      await page.evaluate(() => { document.getElementById('h5-task-list').scrollTop = 0; });

      // ── The merged title bar ──
      const plain = await places(page);
      await merge(page);
      assert.deepEqual(await underButtons(page), [], 'with the list');
      assert.ok((await box(page, '#h5-tasks-title')).x >= 81, 'the title starts right of the buttons');
      assert.ok((await box(page, '#h5-columns-nav .h5-nav-item')).y >= 40, 'the rail starts below the top row');
      assert.equal((await box(page, '#h5-tasks .h5-sheet-header')).height, 40);
      for (const s of ['.h5-header > .MuiToolbar-root', '#h5-tasks .h5-sheet-header', '#h5-columns-nav .h5-nav-drag']) assert.equal(await page.evaluate(q => document.querySelector(q).hasAttribute('data-window-drag'), s), true, `${s} drags the window`);
      await shot(page, 'merged-list.png');
      await page.locator('#h5-sidebar-toggle').click();
      await page.locator('#h5-tasks').waitFor({ state: 'detached' });
      assert.deepEqual(await underButtons(page), [], 'with the list folded');
      assert.ok((await box(page, '#h5-sidebar-toggle')).x >= 81);
      await shot(page, 'merged-folded.png');
      await page.locator('#h5-sidebar-toggle').click();
      // Every panel: Settings, T-Attention, each app of the rail and the panel of all apps.
      const views = await page.evaluate(() => [...document.querySelectorAll('#h5-columns-nav .h5-nav-item')].map(item => item.dataset.view).filter(view => view !== 'sessions'));
      for (const view of views) {
        const item = `#h5-columns-nav .h5-nav-item[data-view="${view}"]`;
        await page.locator(item).click();
        await page.waitForTimeout(700);
        await shot(page, `merged-${view}.png`);
        assert.deepEqual(await underButtons(page), [], `with ${view} open`);
        const bar = page.locator('.h5-layer[data-full] [data-layer-bar]').first();
        if (await bar.count()) {
          await bar.hover({ position: { x: 200, y: 10 } });
          assert.equal(await bar.getAttribute('data-window-drag'), '', `the title row of ${view} drags the window`);
        }
        if (view === 'apps') await page.keyboard.press('Escape'); else await page.locator(item).click();
        await page.waitForTimeout(500);
      }
      // Full screen: the width is 0 and the layout is the one without the attribute.
      await merge(page, 0);
      await page.mouse.move(900, 600);
      const full = await places(page);
      const rows40 = full.map(([s, x, y, w, h]) => (s === '#h5-tasks-title' || s === '#h5-add-task' || s === '#h5-tab-tasks' ? [s, x, w, h] : [s, x, y, w, h]));
      assert.deepEqual(rows40, plain.map(([s, x, y, w, h]) => (s === '#h5-tasks-title' || s === '#h5-add-task' || s === '#h5-tab-tasks' ? [s, x, w, h] : [s, x, y, w, h])), 'full screen: nothing moves right or down (the list title row keeps the 40px of the top row)');
      assert.deepEqual(errors, []);
      await context.close();
    }
    // ── Touch input mode on the wide layout: the sizes and rows of before ──
    {
      const { context, page, errors } = await openPage(browser, { width: 1180, height: 820 }, { touch: true });
      await seed(page);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.input), 'touch');
      assert.equal((await box(page, '.h5-header')).height, 48);
      assert.equal((await box(page, '#h5-columns-nav')).width, 72);
      assert.equal((await box(page, '#h5-app')).x, 376);
      assert.equal(await styleOf(page, '#h5-columns-nav .h5-nav-label', 'display') === 'none', false, 'the labels stay');
      assert.equal(await styleOf(page, head('local|1'), 'position'), 'static', 'no band');
      assert.equal((await box(page, head('local|1'))).height, 44);
      await page.locator('#h5-tab-recent').click();
      await page.locator('.h5-recent-row').first().waitFor();
      assert.equal(await page.locator('#h5-recent-caption').count(), 1);
      await shot(page, 'touch-wide.png');
      assert.deepEqual(errors, []);
      await context.close();
    }
    console.log('compact layout and merged title bar: ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
