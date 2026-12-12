// A new map is in the list at once, and the title follows the root topic ("List after a create" and "The title follows the root topic" in
// docs/design/mind-maps.md), in real Chromium with /api/mindmaps mocked here:
// - the split view (the Mind maps tab's layout, mounted with `embedded`) at 1440px: New map puts its row in the list at once, marked as the open map,
//   while every list read is held back (so the row cannot come from a read, and nothing waits for the 10 s poll); the held read then confirms it;
//   an import from text does the same;
// - typing a new root topic into a map whose title was the root's text changes the title field and the row, and the saved title; after a reload the
//   list has the new title;
// - a title the person typed is kept when the root changes afterwards; making the two equal again links them again;
// - a phone (390px, touch): New map, type a root, Back: the list shows the name at once (no read needed), and the read agrees.
// MINDMAP_ONLY=<text> runs the matching cases.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SELF = { instance_id: 'engine-t01', name: 'T01' };
const failures = [];
const pageErrors = [];
let currentCase = '';
const check = (ok, message) => { if (!ok) { failures.push(`${currentCase}: ${message}`); console.log(`  FAILED ${message}`); } };
const doc = topic => ({ nodeData: { id: 'r', topic, children: [{ id: 'c1', topic: 'Child', children: [] }] }, arrows: [], summaries: [], direction: 1 });
const ago = minutes => new Date(Date.now() - minutes * 60000).toISOString();

function makeWorld() {
  let n = 0;
  const world = {
    maps: new Map(), log: [], listReads: 0,
    held: null, // while set, list reads wait for it (a promise)
    sync: { enabled: true, company_computer: false, cache_only: false, waiting: 0, engines: [SELF], older: [] },
  };
  world.make = (title, data, minutes = 0) => {
    n += 1;
    const map = { id: `7d1f3c2a-0000-4c4c-9a9a-${String(n).padStart(12, '0')}`, title, data, revision: 1, created_at: ago(minutes), updated_at: ago(minutes), by: SELF.instance_id, by_name: SELF.name };
    world.maps.set(map.id, map);
    return map;
  };
  world.hold = () => { let release; world.held = new Promise(resolve => { release = resolve; }); return () => { world.held = null; release(); }; };
  return world;
}

async function serve(world, route) {
  const request = route.request();
  const { pathname } = new URL(request.url());
  const method = request.method();
  const body = request.postData() ? JSON.parse(request.postData()) : undefined;
  const json = (value, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
  if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
  if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
  const summary = ({ data, ...rest }) => ({ ...rest, size: JSON.stringify(data || {}).length });
  if (pathname.startsWith('/api/mindmaps')) {
    world.log.push(`${method} ${pathname}`);
    const tail = pathname.slice('/api/mindmaps'.length);
    if (!tail && method === 'GET') {
      if (world.held) await world.held;
      world.listReads += 1;
      return json({ maps: [...world.maps.values()].map(summary).sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1)), sync: world.sync });
    }
    if (!tail && method === 'POST') return json(world.make(body.title, body.data || null), 201);
    const [, id, part] = tail.match(/^\/([^/]+)(?:\/(head))?$/) || [];
    const map = world.maps.get(id);
    if (!map) return json({ error: 'MINDMAP_NOT_FOUND' }, 404);
    if (part === 'head') return json({ id, title: map.title, revision: map.revision, updated_at: map.updated_at, by: map.by, by_name: map.by_name });
    if (method === 'GET') return json(map);
    if (method === 'PUT') {
      if (body.revision !== map.revision) return json({ error: 'MINDMAP_CONFLICT', current_revision: map.revision }, 409);
      map.revision += 1;
      if (body.data !== undefined) map.data = body.data;
      if (body.title !== undefined) map.title = body.title;
      map.updated_at = new Date().toISOString();
      return json({ id, title: map.title, revision: map.revision, updated_at: map.updated_at });
    }
    return json({ error: 'not mocked' }, 404);
  }
  if (pathname === '/api/remote-servers') return json([]);
  if (pathname === '/api/service-links') return json({ supported: true, links: [] });
  if (pathname === '/api/task-list/hidden-devices') return json({ hidden: [] });
  if (pathname === '/api/system/version') return json({ instance_id: SELF.instance_id, engine_name: SELF.name, name: SELF.name });
  if (pathname === '/api/tasks') return json([]);
  if (pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
  if (pathname === '/api/tasks/terminal-activity' || pathname === '/api/tasks/terminal-subagents') return json({});
  if (pathname === '/api/oss/config') return json({ enabled: false });
  if (pathname === '/api/system/check-update' || pathname === '/api/system/update-status') return json({ status: 'current', local_version: '1.0.0' });
  return json({ error: 'not mocked' }, 404);
}

async function openPage(browser, world, { touch = false } = {}) {
  const context = await browser.newContext({ viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 900 }, isMobile: touch, hasTouch: touch, deviceScaleFactor: touch ? 3 : 1 });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(`${currentCase}: ${error.message}`));
  await page.addInitScript(() => {
    try { localStorage.setItem('h5-apps-pinned', JSON.stringify({ maps: 1 })); } catch { /* none */ } // Mind maps is pinned: the phone bar shows the first pin ("Built in step 6" in docs/design/apps-built-steps-6-11.md)
    window.WebSocket = class { constructor(url) { this.url = url; this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); } send() {} close() { this.readyState = 3; } };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
  });
  await page.route(`${ORIGIN}/**`, route => serve(world, route));
  const load = async () => {
    await page.goto(`${ORIGIN}/h5`);
    await page.waitForFunction(() => typeof window.notify === 'function');
    await page.evaluate(() => { const show = window.notify; window.notices = []; window.notify = (message, type) => { window.notices.push(String(message)); return show(message, type); }; });
  };
  await load();
  // The split view of the Mind maps tab: the same view, mounted `embedded` in an element of its own over the page.
  const mountSplit = async () => {
    await page.evaluate(sources => {
      const frame = document.createElement('div'); // the tab's area: the view fills it (`position: absolute; inset: 0`)
      frame.style.cssText = 'position:fixed;inset:0;z-index:3000';
      const host = document.createElement('div');
      host.id = 'test-split';
      frame.append(host);
      document.body.append(frame);
      window.testView = MindMap.mount(host, { embedded: true, active: true, onClose() {}, notify: (message, kind) => window.notify(message, kind), sources });
    }, [{ key: 'local', label: SELF.name, base: '/api/mindmaps', online: true, instanceId: SELF.instance_id }]);
    await page.locator('#test-split #mm-new').waitFor();
  };
  const openView = async () => {
    if (touch && await page.locator('#h5-tasks').isVisible().catch(() => false)) { await page.locator('#h5-close-tasks').tap(); await page.locator('#h5-tasks').waitFor({ state: 'hidden' }); }
    if (touch) await page.locator('#h5-bnav-maps').tap(); else await page.evaluate(() => window.H5UI.actions.openMindmaps());
    await page.locator('#mm-new').waitFor();
  };
  const rowOf = id => page.locator(`.mm-row[data-id="${id}"]`);
  const rowTitle = id => rowOf(id).locator('.mm-row-title').textContent();
  const titleValue = () => page.locator('.mm-title').inputValue();
  const newestId = () => [...world.maps.keys()].at(-1);
  // Types a new text into the root topic: Home selects it, a character starts editing (replacing the text), Enter commits.
  const typeRoot = async text => {
    await page.locator('.mm-canvas .me-root .me-tpc').waitFor();
    await page.locator('.mm-canvas .me-tpc').first().waitFor();
    await page.evaluate(() => document.querySelector('.mm-canvas me-main, .mm-canvas .map-container')?.focus?.());
    await page.keyboard.press('Home');
    await page.keyboard.press(text[0]);
    await page.locator('#input-box').waitFor();
    await page.keyboard.type(text.slice(1));
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('#input-box'));
  };
  const saved = () => page.locator('.mm-status[data-state="saved"]').waitFor({ timeout: 8000 });
  const waitSaved = async (id, title) => {
    for (let i = 0; i < 80 && world.maps.get(id).title !== title; i += 1) await page.waitForTimeout(100);
    return world.maps.get(id).title;
  };
  return { context, page, load, mountSplit, openView, rowOf, rowTitle, titleValue, newestId, typeRoot, saved, waitSaved };
}

async function splitCase(browser) {
  const world = makeWorld();
  world.make('Old map', doc('Old map'), 30);
  const t = await openPage(browser, world);
  const { page } = t;
  await t.mountSplit();
  await t.rowOf([...world.maps.keys()][0]).waitFor({ timeout: 5000 });

  // New map: the row is there at once and marked, with every list read held back.
  let release = world.hold();
  const readsBefore = world.listReads;
  const started = Date.now();
  await page.locator('#mm-new').click();
  await page.locator('.mm-canvas .me-tpc').first().waitFor({ timeout: 5000 });
  const id = t.newestId();
  await t.rowOf(id).waitFor({ timeout: 2000 });
  check(Date.now() - started < 5000, `the row appeared in ${Date.now() - started} ms`);
  check(world.listReads === readsBefore, 'no list read answered before the row was there');
  check(await t.rowOf(id).getAttribute('data-current') !== null, 'the new row is marked as the open map');
  check(await t.rowOf(id).locator('.mm-row-open').getAttribute('aria-current') === 'true', 'its button is aria-current');
  check(await t.rowTitle(id) === 'Untitled map', `the row's title: ${await t.rowTitle(id)}`);
  check(await page.locator('.mm-note', { hasText: 'Loading...' }).count() === 0, 'no "Loading..." flash');
  release();
  await page.waitForFunction(() => true);
  for (let i = 0; i < 50 && world.listReads === readsBefore; i += 1) await page.waitForTimeout(100);
  check(world.listReads > readsBefore, 'a list read confirms it');
  await page.waitForTimeout(200);
  check(await t.rowOf(id).count() === 1, 'still there after the read');
  check(await t.rowOf(id).getAttribute('data-current') !== null, 'still marked after the read');

  // The root topic's new text renames the map (its title was the root's text).
  await t.typeRoot('Q1 launch');
  check(await t.titleValue() === 'Q1 launch', `the title field follows: ${await t.titleValue()}`);
  check(await t.rowTitle(id) === 'Q1 launch', `the row follows: ${await t.rowTitle(id)}`);
  await t.saved();
  check(await t.waitSaved(id, 'Q1 launch') === 'Q1 launch', `the saved title: ${world.maps.get(id).title}`);
  check(world.maps.get(id).data.nodeData.topic === 'Q1 launch', 'the saved root');

  // Undo brings the old root back, and the title with it (still linked); redo again.
  await page.locator('#mm-action-undo').click();
  await page.waitForFunction(() => document.querySelector('.mm-title').value === 'Untitled map', null, { timeout: 3000 }).catch(() => {});
  check(await t.titleValue() === 'Untitled map', `undo: the title follows back: ${await t.titleValue()}`);
  await page.locator('#mm-action-redo').click();
  await page.waitForFunction(() => document.querySelector('.mm-title').value === 'Q1 launch', null, { timeout: 3000 }).catch(() => {});
  check(await t.titleValue() === 'Q1 launch', `redo: ${await t.titleValue()}`);
  await t.saved();
  await t.waitSaved(id, 'Q1 launch');

  // A title of the person's own stays when the root changes.
  await page.locator('.mm-title').fill('My own name');
  await page.locator('.mm-title').press('Enter');
  check(await t.rowTitle(id) === 'My own name', `the row has the typed title: ${await t.rowTitle(id)}`);
  await t.typeRoot('Q2 launch');
  check(await t.titleValue() === 'My own name', `not linked: the title stays: ${await t.titleValue()}`);
  check(await t.rowTitle(id) === 'My own name', 'the row stays');
  await t.saved();
  check(await t.waitSaved(id, 'My own name') === 'My own name', `saved title: ${world.maps.get(id).title}`);
  for (let i = 0; i < 50 && world.maps.get(id).data.nodeData.topic !== 'Q2 launch'; i += 1) await page.waitForTimeout(100);
  check(world.maps.get(id).data.nodeData.topic === 'Q2 launch', 'a rename never changes the root');

  // Equal again: linked again.
  await page.locator('.mm-title').fill('Q2 launch');
  await page.locator('.mm-title').press('Enter');
  await t.typeRoot('Q3 launch');
  check(await t.titleValue() === 'Q3 launch', `linked again: ${await t.titleValue()}`);
  await t.saved();
  check(await t.waitSaved(id, 'Q3 launch') === 'Q3 launch', `saved: ${world.maps.get(id).title}`);

  // Import from text: the new map's row is there at once too.
  release = world.hold();
  await page.locator('#mm-import').click();
  await page.locator('#mm-import-text').click();
  await page.locator('#mm-import-text-input').fill('# Imported plan\n- One\n- Two');
  await page.locator('.mm-btn-primary', { hasText: 'Create map' }).click();
  await page.locator('.mm-row-title', { hasText: 'Imported plan' }).waitFor({ timeout: 3000 });
  const imported = t.newestId();
  await page.waitForFunction(ref => document.querySelector(`.mm-row[data-id="${ref}"]`)?.hasAttribute('data-current'), imported, { timeout: 5000 }).catch(() => {});
  check(await t.rowOf(imported).getAttribute('data-current') !== null, 'the imported map is marked as the open one');
  check(await t.rowOf(id).count() === 1, 'the first map is still listed');
  release();

  // After a reload the list has the new title (from the service).
  await t.load();
  await t.mountSplit();
  await t.rowOf(id).waitFor({ timeout: 5000 });
  check(await t.rowTitle(id) === 'Q3 launch', `after a reload: ${await t.rowTitle(id)}`);
  await t.context.close();
}

async function phoneCase(browser) {
  const world = makeWorld();
  world.make('Old map', doc('Old map'), 30);
  const t = await openPage(browser, world, { touch: true });
  const { page } = t;
  await t.openView();
  await t.rowOf([...world.maps.keys()][0]).waitFor({ timeout: 5000 });
  await page.locator('#mm-new').tap();
  await page.locator('.mm-canvas .me-tpc').first().waitFor({ timeout: 5000 });
  const id = t.newestId();
  await t.typeRoot('Trip to Kyoto');
  check(await t.titleValue() === 'Trip to Kyoto', `the title field follows: ${await t.titleValue()}`);
  await t.saved();
  // Back: the list shows the name before any list read answers.
  const release = world.hold();
  await page.locator('#mm-back').tap();
  await t.rowOf(id).waitFor({ timeout: 3000 });
  check(await t.rowTitle(id) === 'Trip to Kyoto', `the list shows the name at once: ${await t.rowTitle(id)}`);
  release();
  await page.waitForTimeout(500);
  check(await t.rowTitle(id) === 'Trip to Kyoto', `and after the read: ${await t.rowTitle(id)}`);
  check(world.maps.get(id).title === 'Trip to Kyoto', `saved: ${world.maps.get(id).title}`);
  await t.context.close();
}

const CASES = {
  'computer, split view: a new map is listed at once; the title follows the root while they are the same': splitCase,
  'phone: create, type a root, go back: the list shows the name': phoneCase,
};

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    for (const [name, run] of Object.entries(CASES)) {
      if (process.env.MINDMAP_ONLY && !name.includes(process.env.MINDMAP_ONLY)) continue;
      currentCase = name;
      console.log(`case: ${name}`);
      await run(browser);
    }
  } finally {
    await browser.close();
  }
  assert.deepEqual(failures, [], 'all checks pass');
  assert.deepEqual(pageErrors, [], 'no page errors');
  console.log('Mind map list after a create and title from the root passed.');
})().catch(error => { console.error(error); console.error(failures); process.exit(1); });
