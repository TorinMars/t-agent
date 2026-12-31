// The Updates view of T-Attention ("The page" in docs/design/attention-updates.md), in real Chromium with every route mocked and the stream faked.
// - 1440x900 (pointer): the third entry of the view toggle with the unread count, one 32px line a message, a click and Enter open in place and mark read,
//   one open at a time, Mark all read, Show older, a `change` of kind updates re-reads and keeps the open one, the empty state, the main engine offline
//   with Try again, ?openAttention=updates, no entry on a 404; the rules form's select.
// - 390x844 (touch): rows of at least 44px, buttons at least 44px.
// H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const { openPluginPage } = require('./settings-test-helper.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const MINUTE = 60000;
const pageErrors = [];

// A row of less than a day is meant to be of today: just after midnight it stays at the start of the day instead of falling into yesterday.
const ago = minutes => {
  const at = Date.now() - minutes * MINUTE;
  return new Date(minutes < 1440 ? Math.max(at, new Date().setHours(0, 0, 0, 0)) : at).toISOString();
};
// "Dec 24" this year, "Dec 30, 2026" for a day of another year: the year is expected only then.
const dayPattern = value => {
  const year = new Date(value).getFullYear();
  return `[A-Z][a-z]{2} \\d+${year === new Date().getFullYear() ? '' : `, ${year}`}`;
};
const update = (id, minutes, title, text, extra = {}) => ({
  id, at: ago(minutes), title, text, link: null, level: 'update', read: false,
  from: { name: 'TAGENT-1224', instance_id: 'i1', engine_name: 'T01', task_id: '1', terminal_id: 't1' }, ...extra,
});
const freshUpdates = () => [
  update(9, 1, 'T-Agent v2.356.1 released', 'Fixed: stopping Remote ADB no longer makes the Android app exit.\nAlso a smaller design index, and a much longer line that has to be cut in the list because it does not fit on one line at all.'),
  update(8, 30, 'Upload finished', 'Three videos are uploaded and wait for review.', { level: 'urgent', link: 'https://example.test/videos', from: { name: 'Video making with a very long session name that is cut', instance_id: 'i1', engine_name: 'K01', task_id: '2', terminal_id: 't2' } }),
  update(7, 3000, null, 'A message without a title, sent two days ago.', { read: true }),
];

async function open(browser, { viewport, touch = false, updates = freshUpdates(), mode = 'ok', url = '/h5', lang = 'en', rules = {} } = {}) {
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS ? { deviceScaleFactor: 2 } : {}) });
  const page = await context.newPage();
  const db = { updates, mode, calls: [], rules: { statuses: ['waiting_user'], modes: {}, callDelayMinutes: 0, quietHours: { enabled: false, start: '22:00', end: '08:00', timeZone: '' }, rateLimit: { message: 20, call: 6 }, publicUrl: '', agentMessages: true, ...rules } };
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(value => {
    if (value === 'zh') localStorage.setItem('ta-lang', 'zh');
    window.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() {} };
    window.streams = [];
    window.EventSource = class extends EventTarget {
      constructor(address) { super(); this.url = address; this.readyState = 0; window.streams.push(this); setTimeout(() => { this.readyState = 1; const event = new Event('open'); this.onopen?.(event); this.dispatchEvent(event); }, 50); }
      close() { this.readyState = 2; }
    };
    window.emitChange = change => { for (const stream of window.streams) stream.dispatchEvent(new MessageEvent('change', { data: JSON.stringify(change) })); };
  }, lang);
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, async route => {
    const address = new URL(route.request().url());
    const p = address.pathname;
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
    if (p === '/api/attention' && method === 'GET') return json({ items: [], host: 'T01' });
    if (p === '/api/attention/updates') {
      db.calls.push(`GET ${address.search}`);
      if (db.mode === 'none') return json({ error: 'NOT_FOUND' }, 404);
      if (db.mode === 'offline') return json({ error: 'ATTENTION_MAIN_OFFLINE', message: 'T01, the main engine, is offline. Tasks show again when it is back.' }, 503);
      const before = Number(address.searchParams.get('before') || Infinity);
      const rest = db.updates.filter(entry => entry.id < before);
      return json({ updates: rest.slice(0, db.page || 100), unread: db.updates.filter(entry => !entry.read).length, total: db.updates.length });
    }
    if (p === '/api/attention/updates/read' && method === 'POST') {
      const body = JSON.parse(route.request().postData() || '{}');
      db.calls.push(`POST ${JSON.stringify(body)}`);
      for (const entry of db.updates) if (body.all || (body.ids || []).includes(entry.id)) entry.read = true;
      return json({ unread: db.updates.filter(entry => !entry.read).length });
    }
    if (p === '/api/attention/plugins') return json({ listeners: [], notifiers: [] });
    if (p === '/api/attention-notify/config') {
      if (method === 'PUT') { db.saved = JSON.parse(route.request().postData() || '{}'); Object.assign(db.rules, db.saved); }
      return json({ rules: db.rules, modes: ['message', 'call', 'off'], notifiers: [], recent: [] });
    }
    return json({ error: 'not mocked' }, 404);
  });
  await page.addInitScript(() => { if (!localStorage.getItem('h5-attention-view')) localStorage.setItem('h5-attention-view', 'all'); }); // the List view, not the Desk
  await page.goto(`${ORIGIN}${url}`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().attention && window.H5UI.get().attention.status === 'ready');
  return { context, page, db };
}

const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.waitForTimeout(250); await page.screenshot({ path: path.join(SHOTS, name) }); } };
const openPanel = async page => {
  await page.evaluate(() => window.H5UI.actions.openAttention());
  await page.locator('#h5-attention-view').waitFor({ state: 'visible' });
  await page.waitForTimeout(350);
};
const rows = page => page.locator('.h5-update-row');
const rowOf = (page, id) => page.locator(`.h5-update-row[data-id="${id}"]`);
const height = locator => locator.evaluate(node => Math.round(node.getBoundingClientRect().height * 10) / 10);
const unreadCount = page => page.locator('#h5-attention-updates-count').textContent();
const posts = db => db.calls.filter(call => call.startsWith('POST'));

async function pointerChecks(browser) {
  const { context, page, db } = await open(browser, { viewport: { width: 1440, height: 900 } });
  await openPanel(page);
  await page.locator('#h5-attention-view [data-value="updates"]').waitFor();
  assert.deepEqual(await page.locator('#h5-attention-view button').evaluateAll(nodes => nodes.map(node => node.dataset.value)), ['desk', 'all', 'calendar', 'updates']);
  assert.equal(await unreadCount(page), '2');
  await page.locator('#h5-attention-view [data-value="updates"]').click();
  await rows(page).first().waitFor();
  assert.equal(await page.locator('#h5-attention-add-form, #h5-attention-body').count(), 0, 'only the updates');
  assert.equal(await rows(page).count(), 3);
  for (const id of [9, 8, 7]) assert.equal(await height(rowOf(page, id).locator('.h5-update-open')), 32, 'one line');
  assert.match(await rowOf(page, 9).locator('.h5-update-time').textContent(), /^\d\d:\d\d$/);
  assert.match(await rowOf(page, 7).locator('.h5-update-time').textContent(), new RegExp(`^${dayPattern(db.updates.find(entry => entry.id === 7).at)}, \\d\\d:\\d\\d$`));
  assert.equal(await rowOf(page, 8).locator('.h5-update-urgent').textContent(), 'Urgent');
  assert.ok((await rowOf(page, 8).locator('.h5-update-from').evaluate(node => node.getBoundingClientRect().width)) <= 180);
  await shot(page, 'updates-unread-1440.png');

  await rowOf(page, 9).locator('.h5-update-open').click();
  assert.match(await rowOf(page, 9).locator('.h5-update-text').textContent(), /Fixed: stopping[\s\S]*design index/);
  await page.waitForFunction(() => document.querySelector('#h5-attention-updates-count')?.textContent === '1');
  assert.deepEqual(posts(db), ['POST {"ids":[9]}']);
  // Enter on the focused row opens it; the one that was open closes.
  await rowOf(page, 8).locator('.h5-update-open').focus();
  await page.keyboard.press('Enter');
  assert.equal(await rows(page).locator('.h5-update-text').count(), 1);
  assert.equal(await rowOf(page, 8).locator('.h5-update-link').getAttribute('href'), 'https://example.test/videos');
  await page.waitForFunction(() => !document.querySelector('#h5-attention-updates-count'));
  assert.equal(await page.locator('#h5-attention-updates-read-all').count(), 0, 'nothing unread');
  await shot(page, 'updates-open-1440.png');

  // A change of the list: the count at once, the list read again, the open one stays.
  db.updates.unshift(update(10, 0, 'A new one', 'Just in.'));
  await page.evaluate(() => window.emitChange({ kind: 'updates', unread: 1 }));
  await rowOf(page, 10).waitFor();
  assert.equal(await unreadCount(page), '1');
  assert.equal(await rowOf(page, 8).getAttribute('data-open'), 'true');
  await page.locator('#h5-attention-updates-read-all').click();
  await page.waitForFunction(() => !document.querySelector('#h5-attention-updates-count'));
  assert.equal(posts(db).at(-1), 'POST {"all":true}');

  // Older ones.
  db.page = 2;
  await page.evaluate(() => { window.H5UI.set(s => ({ attention: { ...s.attention, updates: { ...s.attention.updates, items: [] } } })); window.H5UI.actions.attentionUpdatesLoad(); });
  await page.locator('#h5-attention-updates-older').click();
  await page.waitForFunction(() => document.querySelectorAll('.h5-update-row').length === 4);
  assert.match(db.calls.filter(call => call.includes('before=')).at(-1), /before=9/);

  // The choice is remembered like List and Calendar; another view shows the count only.
  await page.locator('#h5-attention-view [data-value="all"]').click();
  await page.evaluate(() => window.emitChange({ kind: 'updates', unread: 3 }));
  await page.waitForFunction(() => document.querySelector('#h5-attention-updates-count')?.textContent === '3');
  await context.close();
}

async function stateChecks(browser) {
  let made = await open(browser, { viewport: { width: 1440, height: 900 }, updates: [], url: '/h5?openAttention=updates' });
  await made.page.locator('#h5-attention-updates-empty').waitFor();
  assert.equal(await made.page.locator('#h5-attention-updates-empty').textContent(), 'No updates yet. What agent sessions send with tcli notify is kept here for 7 days.');
  assert.equal(new URL(made.page.url()).search, '', 'the address is cleaned');
  await shot(made.page, 'updates-empty-1440.png');
  await made.context.close();

  made = await open(browser, { viewport: { width: 1440, height: 900 }, mode: 'offline', url: '/h5?openAttention=updates' });
  await made.page.locator('#h5-attention-updates-error').waitFor();
  assert.match(await made.page.locator('#h5-attention-updates-error').textContent(), /T01, the main engine, is offline/);
  await shot(made.page, 'updates-offline-1440.png');
  made.db.mode = 'ok';
  await made.page.locator('#h5-attention-updates-retry').click();
  await rows(made.page).first().waitFor();
  await made.context.close();

  made = await open(browser, { viewport: { width: 1440, height: 900 }, mode: 'none' });
  await openPanel(made.page);
  assert.equal(await made.page.locator('#h5-attention-view [data-value="updates"]').count(), 0, 'no route, no entry');
  await made.page.evaluate(() => window.H5UI.actions.openAttention({ view: 'updates' }));
  await made.page.locator('#h5-attention-body').waitFor();
  await made.context.close();
}

async function ruleChecks(browser, viewport, touch) {
  const { context, page, db } = await open(browser, { viewport, touch, rules: { updates: 'quiet' } });
  const attention = await openPluginPage(page, 'feature:attention');
  const toggle = page.locator('#h5-notify-updates');
  await toggle.waitFor();
  assert.match(await page.locator('#h5-notify-updates-hint').textContent(), /--urgent reaches you at once/);
  assert.equal(await toggle.locator('[data-value="quiet"]').getAttribute('aria-pressed'), 'true');
  if (touch) assert.ok(await toggle.locator('[data-value="bubble"]').evaluate(node => node.getBoundingClientRect().height) >= 43.99, 'a finger target');
  await toggle.scrollIntoViewIfNeeded();
  await shot(page, `rules-updates-${viewport.width}.png`);
  await toggle.locator('[data-value="bubble"]').click();
  for (let i = 0; i < 100 && !db.saved; i += 1) await page.waitForTimeout(20);
  assert.equal(db.saved.updates, 'bubble');
  await context.close();
}

async function touchChecks(browser) {
  const { context, page } = await open(browser, { viewport: { width: 390, height: 844 }, touch: true });
  await openPanel(page);
  await page.locator('#h5-attention-view [data-value="updates"]').tap();
  await rows(page).first().waitFor();
  for (const id of [9, 8, 7]) assert.ok(await height(rowOf(page, id).locator('.h5-update-open')) >= 44, 'a finger target');
  assert.ok(await height(page.locator('#h5-attention-updates-read-all')) >= 43.99);
  assert.equal(await page.locator('#h5-attention-fab').count(), 0, 'no round + over the updates');
  await shot(page, 'updates-unread-390.png');
  await rowOf(page, 8).locator('.h5-update-open').tap();
  assert.ok(await height(rowOf(page, 8).locator('.h5-update-link')) >= 43.99);
  await shot(page, 'updates-open-390.png');
  await context.close();
  for (const [mode, updates, name] of [['ok', [], 'updates-empty-390.png'], ['offline', [], 'updates-offline-390.png']]) {
    const made = await open(browser, { viewport: { width: 390, height: 844 }, touch: true, mode, updates, url: '/h5?openAttention=updates' });
    await made.page.locator(mode === 'ok' ? '#h5-attention-updates-empty' : '#h5-attention-updates-error').waitFor();
    if (mode === 'offline') assert.ok(await height(made.page.locator('#h5-attention-updates-retry')) >= 43.99);
    await shot(made.page, name);
    await made.context.close();
  }
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    await pointerChecks(browser);
    console.log('attention updates, pointer: ok');
    await stateChecks(browser);
    console.log('attention updates, states: ok');
    await touchChecks(browser);
    console.log('attention updates, touch: ok');
    await ruleChecks(browser, { width: 1440, height: 900 }, false);
    await ruleChecks(browser, { width: 390, height: 844 }, true);
    console.log('attention updates, the rule: ok');
    assert.deepEqual(pageErrors, []);
    console.log('h5 attention updates browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
