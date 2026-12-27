// Mind map topics linked to T-Attention tasks, T-Attention's side and the page's doors (docs/design/mind-map-task-links.md), in real Chromium at computer
// and phone size with mocked routes and a stand-in for the mind map view (public/js/mindmap.js): "View in mind map" in a row and in the edit view (this
// machine, a connected service, a read copy) reaches the view's `open`; `?map=…&topic=…` does too and is taken out of the address; a topic that is not
// there gives a notice; the view is handed `options.tasks`. Set SCREENSHOTS=<folder> to save attention-map-link.png and attention-map-link-390.png.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };

const LOCAL_TASKS = [{ id: 1, title: 'Here', status: 'doing' }];
const at = '2026-11-26T08:00:00.000Z';
const item = (id, title, extra = {}) => ({ id, title, status: 'working', notes: '', source: 'claude', created_at: at, updated_at: at, ...extra });
const ref = (topic, title = 'Release plan') => ({ instance: 'inst-here', map: '11111111-1111-4111-8111-111111111111', topic, title });
const LOCAL_ITEMS = [
  item(3, 'Write the release note', { meta: { keep: 1, mindmap: ref('t3') } }),
  item(5, 'A task with a link and a topic', { link_url: 'https://example.test/x', meta: { mindmap: ref('t5') } }),
  item(6, 'A task without a topic'),
];
const REMOTE_ITEMS = [item(4, 'Remote task', { meta: { mindmap: ref('gone') } })];
const COPIES = { items: [{ ...item(8, 'Copy of an offline device', { meta: { mindmap: ref('t8') } }), copy: true, owner: 'inst-away' }], owners: [{ instance_id: 'inst-away', name: 'Away', host: 'away', engine: null, linked: false, online: false, as_of: at }] };
const STAND_IN = `const MindMap = { mount(element, options) {
  window.mapMounts = (window.mapMounts || 0) + 1; window.mapTasks = options.tasks; window.opened = window.opened || [];
  return { flush: async () => {}, setSources() {}, destroy() { element.textContent = ''; }, open: async target => { window.opened.push(target); return target.topic !== 'gone'; } };
} };`;

async function openPage(browser, wide, query) {
  const context = await browser.newContext(wide ? { viewport: { width: 1440, height: 900 } } : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const state = { errors: [] };
  page.on('pageerror', error => state.errors.push(error.message));
  await page.addInitScript(() => {
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen?.(); } }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    window.streams = [];
    window.EventSource = class extends EventTarget {
      constructor(url) { super(); this.url = url; this.readyState = 0; window.streams.push(this); setTimeout(() => { if (this.readyState !== 2) { this.readyState = 1; this.dispatchEvent(new Event('open')); } }, 0); }
      close() { this.readyState = 2; }
    };
    window.push = (event, data) => {
      const stream = window.streams.filter(s => s.readyState === 1 && s.url === '/api/attention/stream?tab=1&copies=1').at(-1);
      if (!stream) return false;
      stream.dispatchEvent(new MessageEvent(event, { data: JSON.stringify(data) }));
      return true;
    };
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }).catch(() => {});
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (p === '/js/mindmap.js') return route.fulfill({ contentType: 'application/javascript', body: STAND_IN });
    if (/^\/(js|css|vendor)\//.test(p)) return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', p)) });
    if (p === '/api/remote-servers') return json([{ id: 7, name: 'Laptop', status: 'online', instance_id: 'inst-laptop' }]);
    if (p === '/api/remote-servers/7/info') return json({ capabilities: ['terminal:control', 'attention:remote'] });
    if (p === '/api/system/version') return json({ engine_name: 'Desk', instance_id: 'inst-here' });
    if (/^\/api\/attention\/\d+$/.test(p) && method === 'GET') { const found = LOCAL_ITEMS.find(entry => String(entry.id) === p.split('/').pop()); return found ? json({ item: found, events: [] }) : json({ error: 'NOT_FOUND' }, 404); }
    if (p === '/api/tasks' && method === 'GET') return json(LOCAL_TASKS);
    if (p === '/api/remote-servers/7/tasks' && method === 'GET') return json([]);
    if (/^\/api(\/remote-servers\/7)?\/task-groups$/.test(p)) return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (/\/tasks\/\d+\/terminals$/.test(p)) return json([]);
    if (/\/terminal-activity$/.test(p)) return json({});
    if (/\/terminal-subagents$/.test(p)) return json({});
    if (p === '/api/attention' && method === 'GET') return json({ items: LOCAL_ITEMS, host: 'mac', instance_id: 'inst-here', copies: COPIES });
    // The connected service's list answers later than this machine's: the edit view waits for it.
    if (p === '/api/remote-servers/7/attention' && method === 'GET') { return json({ items: REMOTE_ITEMS, host: 'laptop', instance_id: 'inst-laptop' }); }
    if (p === '/api/attention/stream/seen' && method === 'POST') return json({ ok: true });
    return json({ error: 'not mocked' }, 404);
  });
  await page.addInitScript(() => { if (!localStorage.getItem('h5-attention-view')) localStorage.setItem('h5-attention-view', 'all'); }); // the List view, not the Desk
  await page.goto(`${ORIGIN}/h5${query}`);
  return { context, page, state, label: `${wide ? 'computer' : 'phone'} ${query || '(no link)'}` };
}

const row = (page, title) => page.locator('#h5-attention-sheet .h5-attention-row').filter({ hasText: title });
const opened = async (page, count) => { await page.waitForFunction(n => (window.opened || []).length >= n, count, { timeout: 8000 }); return page.evaluate(() => window.opened.at(-1)); };
const openPanel = async page => {
  await page.waitForFunction(() => window.H5UI && window.H5UI.actions.openAttention && window.H5UI.actions.openMindmap, null, { timeout: 8000 });
  await page.evaluate(() => window.H5UI.actions.openAttention());
  await row(page, 'Write the release note').waitFor({ state: 'visible', timeout: 8000 });
};
const notice = page => page.getByText('This topic is no longer in the mind map');

async function rows(browser, wide) {
  const { context, page, state, label } = await openPage(browser, wide, '');
  await openPanel(page);
  await row(page, 'Copy of an offline device').waitFor({ state: 'visible', timeout: 8000 });
  const button = title => row(page, title).locator('.h5-attention-row-map');
  assert.equal(await button('Write the release note').getAttribute('aria-label'), 'View in mind map', `${label}: named`);
  assert.equal(await button('Write the release note').getAttribute('title'), 'View in mind map');
  assert.equal(await button('A task without a topic').count(), 0, `${label}: no button without a topic`);
  assert.equal(await button('A task with a link and a topic').count(), 1, `${label}: beside the row link`);
  // The panel has faded in before the picture.
  if (process.env.SCREENSHOTS) { await page.waitForTimeout(600); await page.screenshot({ path: path.join(process.env.SCREENSHOTS, wide ? 'attention-map-link-list.png' : 'attention-map-link-390-list.png') }); }
  let count = 0;
  for (const [title, topic] of [['Write the release note', 't3'], ['Copy of an offline device', 't8']]) {
    await openPanel(page);
    await button(title).click();
    assert.equal((await opened(page, ++count)).topic, topic, `${label}: ${title}`);
    await page.locator('#h5-attention-sheet').waitFor({ state: 'hidden', timeout: 8000 });
    assert.equal(await page.locator('#h5-attention-edit').count(), 0, `${label}: the button does not open the edit view`);
    assert.equal(await notice(page).count(), 0, `${label}: no notice for a topic that is there`);
    await page.evaluate(() => window.H5UI.actions.closeMindmaps());
  }
  // A task of a connected service whose topic is gone.
  await openPanel(page);
  await button('Remote task').click();
  assert.equal((await opened(page, ++count)).topic, 'gone');
  await notice(page).first().waitFor({ state: 'visible', timeout: 8000 });
  // The view is handed the tasks object.
  const seen = await page.evaluate(() => ({ available: window.mapTasks.available, first: window.mapTasks.resolve({ instance: 'inst-here', id: 3 }), away: window.mapTasks.resolve({ instance: 'inst-away', id: 8 }), other: window.mapTasks.resolve({ instance: 'inst-laptop', id: 4 }), list: window.mapTasks.list().map(entry => entry.title) }));
  assert.equal(seen.available, true);
  assert.equal(seen.first.state, 'ok');
  assert.equal(seen.first.item.title, 'Write the release note');
  assert.equal(seen.away.state, 'offline');
  assert.equal(seen.other.state, 'ok');
  assert.ok(seen.list.includes('Remote task'), `${label}: the open tasks of every engine`);
  // Open a task from the map: T-Attention with its edit view.
  await page.evaluate(() => window.mapTasks.open({ instance: 'inst-laptop', id: 4 }));
  await page.locator('#h5-attention-edit #h5-attention-edit-name').waitFor({ state: 'visible', timeout: 8000 });
  assert.equal(await page.locator('#h5-attention-edit-name').inputValue(), 'Remote task');
  assert.deepEqual(state.errors, [], `${label}: no page errors`);
  await context.close();
}

async function editView(browser, wide) {
  const { context, page, state, label } = await openPage(browser, wide, '?openAttention=local:3');
  const way = page.locator('#h5-attention-edit-map');
  await way.waitFor({ state: 'visible', timeout: 8000 });
  assert.match(await way.innerText(), /View in mind map\s*Release plan/i);
  if (process.env.SCREENSHOTS) await page.waitForTimeout(600);
  if (process.env.SCREENSHOTS) await page.screenshot({ path: path.join(process.env.SCREENSHOTS, wide ? 'attention-map-link.png' : 'attention-map-link-390.png') });
  // With edits it asks first.
  await page.locator('#h5-attention-edit-name').fill('Changed');
  await way.click();
  await page.getByRole('button', { name: 'Discard' }).click();
  assert.equal((await opened(page, 1)).topic, 't3', `${label}: the edit view's way to the topic`);
  await page.locator('#h5-attention-edit').waitFor({ state: 'detached', timeout: 8000 });
  assert.deepEqual(state.errors, [], `${label}: no page errors`);
  await context.close();
}

async function linked(browser, wide) {
  const query = `?keep=1&map=${encodeURIComponent('inst-here|11111111-1111-4111-8111-111111111111')}&topic=t3`;
  const { context, page, state, label } = await openPage(browser, wide, query);
  assert.deepEqual(await opened(page, 1), { instance: 'inst-here', map: '11111111-1111-4111-8111-111111111111', topic: 't3' }, `${label}: the link reaches open`);
  assert.equal(await page.evaluate(() => location.search), '?keep=1', `${label}: taken out of the address`);
  assert.equal(await notice(page).count(), 0);
  assert.deepEqual(state.errors, [], `${label}: no page errors`);
  await context.close();
  const missing = await openPage(browser, wide, '?map=inst-here%7Cabc&topic=gone');
  await notice(missing.page).first().waitFor({ state: 'visible', timeout: 8000 });
  assert.deepEqual(missing.state.errors, [], `${label}: no page errors`);
  await missing.context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    for (const wide of [true, false]) {
      await rows(browser, wide);
      await editView(browser, wide);
      await linked(browser, wide);
    }
    console.log('h5 map task links: ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
