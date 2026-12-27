// The dense rows of T-Attention and the Needs you sheet ("Dense rows with a pointer" in docs/design/page-attention.md), in real Chromium with every route
// mocked (made-up tasks: long titles and reasons, Chinese text, sub-tasks three levels deep, every status).
// - 1440x900 (pointer): a one-line row and a heading are 32px, a row with a second line at most 56px, a row of the Needs you sheet at most 64px, a
//   search result 32px; the full text is in the tooltip; every button of a row still works (the circle, Confirm, Reject, Handled, Later, the link,
//   Details, the fold, a click on the second line).
// - 390x844 (touch): the taller rows as before (no dense row), every button at least 44px.
// H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const AT = new Date(Date.now() - 60000).toISOString();
const LONG = 'A very long made-up title that goes on and on so that it cannot possibly fit on one line of the list, even with the panel of a wide screen open';
const REASON = 'Made-up question: the change would rename three columns and drop one index; say whether to go on with it now, or wait for the nightly copy';
const item = (id, status, extra = {}) => ({ id, title: `Item ${id}`, status, priority: 'none', source: 'user', parent_id: null, custom_status: null, result: null, updated_at: AT, created_at: AT, sort_order: id, ...extra });
const freshItems = () => [
  item(1, 'waiting_user', { title: '\u68c0\u67e5\u4e2d\u6587\u6807\u9898\u548c\u5f88\u957f\u7684\u539f\u56e0\u8bf4\u660e', attention_reason: '\u9700\u8981\u4f60\u786e\u8ba4\uff1a\u662f\u5426\u73b0\u5728\u53d1\u5e03\uff0c\u8fd8\u662f\u7b49\u665a\u4e0a\u7684\u5907\u4efd\u5b8c\u6210\u4ee5\u540e\u518d\u53d1\u5e03', source: 'claude' }),
  item(2, 'review', { title: LONG, attention_reason: REASON, result: 'Two parts rebuilt', priority: 'high', due_date: '2026-01-02' }),
  item(3, 'review', { title: 'Review the landing page', link_url: 'https://example.test/pr/1' }),
  item(4, 'working', { title: 'Release the made-up app', custom_status: 'building' }),
  item(5, 'todo', { title: 'Write release notes', parent_id: 4 }),
  item(6, 'working', { title: 'Collect changes', parent_id: 5, notes: 'reading the log' }),
  item(7, 'waiting_user', { title: 'Ask the team', parent_id: 6, attention_reason: 'Which branch?' }),
  item(8, 'todo', { title: LONG }),
  item(9, 'todo', { title: 'Short task' }),
  item(10, 'done', { title: 'Old work', result: 'Shipped' }),
  item(11, 'failed', { title: 'Broken build', attention_reason: 'Exit code 2' }),
  item(12, 'cancelled', { title: 'Dropped idea' }),
];
const pageErrors = [];

async function openPage(browser, { viewport, touch = false }) {
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS ? { deviceScaleFactor: 2 } : {}) });
  const page = await context.newPage();
  const calls = [];
  const db = { items: freshItems() };
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.opened = [];
    window.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() {} };
    window.EventSource = class extends EventTarget {
      constructor(url) { super(); this.url = url; this.readyState = 0; setTimeout(() => { this.readyState = 1; const event = new Event('open'); this.onopen?.(event); this.dispatchEvent(event); }, 50); }
      close() { this.readyState = 2; }
    };
  });
  await page.addInitScript(activityStreamMock);
  await context.route('https://example.test/**', route => route.fulfill({ contentType: 'text/html', body: 'linked' }));
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) {
      const file = path.join(root, 'public', p);
      if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(file) });
    }
    if (p === '/api/remote-servers') return json([]);
    if (p === '/api/tasks' && method === 'GET') return json([]);
    if (p === '/api/task-groups') return json([]);
    if (p === '/api/attention' && method === 'GET') return json({ items: db.items, host: 'T01' });
    const one = p.match(/^\/api\/attention\/(\d+)$/);
    if (one && method === 'PATCH') {
      const body = JSON.parse(route.request().postData() || '{}');
      calls.push({ path: p, body });
      const found = db.items.find(entry => entry.id === Number(one[1]));
      Object.assign(found, body, { updated_at: new Date().toISOString() });
      return json(found);
    }
    if (one && method === 'GET') return json({ item: db.items.find(entry => entry.id === Number(one[1])), events: [] });
    return json({ error: 'not mocked' }, 404);
  });
  await page.addInitScript(() => { if (!localStorage.getItem('h5-attention-view')) localStorage.setItem('h5-attention-view', 'all'); }); // the List view, not the Desk
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().attention && window.H5UI.get().attention.status === 'ready');
  return { context, page, calls, db };
}

const height = locator => locator.evaluate(node => Math.round(node.getBoundingClientRect().height * 10) / 10);
const heights = (page, selector) => page.locator(selector).evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().height * 10) / 10));
const row = (page, id) => page.locator(`#h5-attention-sheet .h5-attention-row[data-id="${id}"]`);
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name) }); } };
const openPanel = async page => {
  await page.evaluate(() => window.H5UI.actions.openAttention());
  await row(page, 9).waitFor({ state: 'visible' });
  await page.waitForFunction(() => { const panel = document.querySelector('#h5-attention-sheet .h5-attention-panel'); return panel && ['none', 'matrix(1, 0, 0, 1, 0, 0)'].includes(getComputedStyle(panel).transform); });
};
const patched = async (page, calls, id, body) => {
  for (let i = 0; i < 100 && !calls.some(call => call.path === `/api/attention/${id}`); i += 1) await page.waitForTimeout(20);
  const call = calls.find(entry => entry.path === `/api/attention/${id}`);
  assert.ok(call, `a request for task ${id}`);
  for (const [key, value] of Object.entries(body)) assert.equal(call.body[key], value, `task ${id}: ${key}`);
};

async function pointerChecks(browser) {
  const { context, page, calls } = await openPage(browser, { viewport: { width: 1440, height: 900 } });
  assert.equal(await page.evaluate(() => window.H5UI.get().input), 'pointer');
  await openPanel(page);
  await shot(page, 'dense-pointer-list.png');

  // Above the list: the view toggle is in the title row, and the add field and "When" are one line of 32px.
  const box = selector => page.locator(selector).evaluate(node => node.getBoundingClientRect().toJSON());
  assert.equal(await page.locator('#h5-attention-sheet [data-layer-bar] #h5-attention-view').count(), 1, 'the toggle is in the title row');
  const [bar, title, view, counts] = [await box('#h5-attention-sheet [data-layer-bar]'), await box('#h5-attention-title'), await box('#h5-attention-view'), await box('#h5-attention-counts')];
  assert.ok(bar.height <= 41 && view.left >= title.right && view.right <= counts.left, 'title, toggle, counts');
  const [field, add, when] = [await box('#h5-attention-add-form .MuiOutlinedInput-root'), await box('#h5-attention-add'), await box('#h5-attention-when')];
  assert.equal(Math.round(field.height), 32, 'the dense field');
  assert.equal(Math.round(add.height), 32);
  assert.ok(when.left >= add.right && Math.abs(when.top + when.height / 2 - field.top - field.height / 2) <= 1, 'When is on the line of the field');
  const first = await box('#h5-attention-body');
  assert.ok(first.top - bar.top <= 90, `the list starts ${first.top - bar.top}px under the top`);
  // One count of "Needs you": items 1, 2, 3 and 7 need the person; 4, 5 and 6 are drawn in the same tree and are not counted.
  assert.equal(await page.locator('#h5-attention-counts').textContent(), 'Needs you: 4 \u00b7 Open: 9');
  assert.equal(await page.locator('#h5-attention-sheet .h5-attention-group[data-group="needs_you"] .h5-attention-group-count').textContent(), '4');
  assert.equal(await page.locator('#h5-nav-attention-count').textContent(), '4');

  for (const id of [4, 5, 9, 8]) assert.equal(await height(row(page, id)), 32, `row ${id} is one line`);
  assert.ok(await height(row(page, 6)) <= 64, `row 6: ${await height(row(page, 6))}`);
  for (const id of [1, 2, 3, 7]) {
    assert.ok(await height(row(page, id)) > 56, `row ${id} is an ask`);
    assert.equal(await row(page, id).locator('.MuiButton-contained').count(), 1, `one contained button on row ${id}`);
  }
  for (const size of await heights(page, '#h5-attention-sheet .h5-attention-group-title[data-group]:not(span), #h5-attention-closed-toggle')) assert.ok(size >= 28 && size <= 32, `a heading: ${size}`);
  for (const size of await heights(page, '#h5-attention-sheet .h5-attention-row button')) assert.ok(size <= 32, `a button of a row: ${size}`);
  assert.equal(await row(page, 9).locator('.h5-attention-status').textContent(), 'To do', 'the status at the start');
  assert.match(await row(page, 9).locator('.h5-attention-updated').textContent(), /^\d\d-\d\d \d\d:\d\d$/);
  const tooltip = await row(page, 2).locator('.h5-attention-open').getAttribute('title');
  for (const part of [LONG, REASON, 'Two parts rebuilt']) assert.ok(tooltip.includes(part), `the tooltip has ${part}`);
  assert.equal(await row(page, 2).locator('.h5-attention-priority').textContent(), 'High');
  assert.equal(await row(page, 2).locator('.h5-attention-due').textContent(), 'Due 2026-01-02');
  assert.equal(await row(page, 1).locator('.h5-attention-source').textContent(), 'claude');
  // The sub-tasks keep their indent.
  const left = id => row(page, id).locator('.h5-attention-check').evaluate(node => node.getBoundingClientRect().left);
  assert.deepEqual([await left(5) - await left(4), await left(6) - await left(5), await left(7) - await left(6)], [16, 16, 16]);

  // Every button.
  assert.equal(await row(page, 3).locator('.h5-attention-row-link').getAttribute('href'), 'https://example.test/pr/1');
  const popup = context.waitForEvent('page');
  await row(page, 3).locator('.h5-attention-row-link').click();
  await (await popup).close();
  await row(page, 4).locator('.h5-attention-fold').click();
  await row(page, 5).waitFor({ state: 'detached' });
  await row(page, 4).locator('.h5-attention-fold').click();
  await row(page, 5).waitFor({ state: 'visible' });
  const edit = page.locator('#h5-attention-edit .MuiDialog-paper');
  for (const target of ['.h5-ask-text', '.h5-attention-updated', '.h5-attention-title']) {
    await row(page, 2).locator(target).click();
    await edit.waitFor({ state: 'visible' });
    assert.equal(await page.locator('#h5-attention-edit-name').inputValue(), LONG, `${target} opens the task`);
    await page.keyboard.press('Escape');
    await edit.waitFor({ state: 'hidden' });
  }
  await row(page, 9).locator('.h5-attention-check').click();
  await patched(page, calls, 9, { status: 'done' });
  await row(page, 3).locator('.h5-attention-action[data-action="confirm"]').click();
  await patched(page, calls, 3, { status: 'done' });
  await row(page, 2).locator('.h5-attention-action[data-action="reject"]').click();
  await page.locator('#h5-attention-reject-reason').fill('Not yet');
  await page.locator('#h5-attention-reject-confirm').click();
  await patched(page, calls, 2, { status: 'working' });
  await row(page, 1).locator('.h5-attention-action[data-action="mark-as-done"]').click();
  await patched(page, calls, 1, { status: 'done' });

  // The search: one line each, the status first.
  await page.locator('#h5-attention-search').click();
  assert.equal(await page.locator('#h5-search-clear').count(), 0, 'no clear button on an empty field');
  await page.locator('#h5-search-field').fill('release');
  assert.equal(await page.locator('#h5-search-clear').count(), 1);
  assert.equal(await page.locator('#h5-search-close').count(), 0, 'one X only');
  const [backBox, fieldBox] = [await box('#h5-search-back'), await box('#h5-search-field')];
  assert.ok(backBox.right <= fieldBox.left, 'the way out is the back arrow at the left');
  await page.locator('.h5-search-result').first().waitFor();
  for (const size of await heights(page, '.h5-search-result')) assert.equal(size, 32, 'a search result');
  assert.equal(await page.locator('.h5-search-result .h5-attention-status').first().count(), 1);
  await shot(page, 'dense-pointer-search.png');
  await page.locator('.h5-search-result').first().click();
  await edit.waitFor({ state: 'visible' });
  await context.close();

  // The Needs you sheet.
  const needs = await openPage(browser, { viewport: { width: 1440, height: 900 } });
  await needs.page.evaluate(() => window.H5UI.actions.openNeeds());
  await needs.page.locator('#h5-needs-sheet .h5-needs-row').first().waitFor();
  for (const node of await needs.page.locator('#h5-needs-sheet .h5-needs-row').all()) assert.equal(await node.locator('.MuiButton-contained').count(), 1, 'one contained button a row');
  for (const size of await heights(needs.page, '#h5-needs-sheet .h5-needs-action')) assert.equal(size, 28, 'a button of the sheet');
  assert.ok((await needs.page.locator('#h5-needs-sheet .h5-needs-row[data-key="local:2"] .h5-needs-open').getAttribute('title')).includes(REASON));
  await shot(needs.page, 'dense-pointer-needs.png');
  await needs.page.locator('#h5-needs-sheet .h5-needs-row[data-key="local:3"] .h5-needs-action[data-action="confirm"]').click();
  await patched(needs.page, needs.calls, 3, { status: 'done' });
  await needs.page.locator('#h5-needs-sheet .h5-needs-row[data-key="local:1"] .h5-needs-detail').click();
  await needs.page.locator('#h5-attention-edit .MuiDialog-paper').waitFor({ state: 'visible' });
  await needs.context.close();
}

async function touchChecks(browser) {
  const { context, page } = await openPage(browser, { viewport: { width: 390, height: 844 }, touch: true });
  await openPanel(page);
  await shot(page, 'dense-touch-list.png');
  assert.equal(await page.locator('#h5-attention-sheet header #h5-attention-view').count(), 0, 'with a finger the toggle keeps a row of its own');
  assert.equal(await page.locator('#h5-attention-sheet div.h5-attention-group[data-group="needs_you"] .h5-attention-group-count, #h5-attention-sheet [data-group="needs_you"] .h5-attention-group-count').first().textContent(), '4');
  assert.equal(await page.locator('.h5-attention-second, .h5-attention-trail').count(), 0, 'no dense row with a finger');
  assert.ok(await height(row(page, 9)) > 56, 'the taller rows');
  for (const size of await heights(page, '#h5-attention-sheet .h5-attention-row button')) assert.ok(size >= 43.99, `44px: ${size}`);
  for (const size of await heights(page, '#h5-attention-sheet div.h5-attention-group-title[data-group]')) assert.equal(size, 44, 'a heading');
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await pointerChecks(browser);
    await touchChecks(browser);
    assert.deepEqual(pageErrors, []);
    console.log('h5 attention dense browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
