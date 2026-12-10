// T-Attention list: done with Undo, reminders you can act on, Later and quick add with a time (scripts/h5-shell/Attention.jsx, attention-feed.mjs,
// attention-model.mjs, attention-undo.mjs, AttentionLater.jsx, Notice.jsx; "Later and Undo" in docs/design/page-attention.md), in real Chromium with the
// API mocked by Playwright routes, a fake EventSource and a fixed clock (Friday 2026-11-20 10:00 local time):
// - one count: the badge and the header line count tasks waiting for you + tasks in review + reminders that are due (1 + 1 + 2 = 4);
// - a due reminder's row has "Due now" and a 44px Later button; the Later menu (In 1 hour, This evening, Tomorrow, Pick a time…) moves a one-off reminder
//   (POST /:id/snooze { until }) and a recurring one (its rule stays); "Moved to <time>" with Undo (until: null); Pick a time… and its check;
// - the circle: "Marked done: <title>" with Undo (one PATCH with the status and the place), a recurring task that still waits "Skipped <time> · next <time>"
//   with Undo (one POST /:id/restore), a recurring one that was due "Marked done" with Undo (back to due); an engine without the capability gets no Undo;
// - the toast of a reminder that comes due: Open (the task's edit view), Later (the menu, with the panel closed) and Done (with Undo);
// - quick add: the "When" chip (None, Today 18:00 not once it is past, Tomorrow 09:00, Pick…) sends a once schedule; the field is empty and focused again,
//   the chip None again, "Added: <title>" with Edit; no chip on an engine without attention:schedule;
// - Reject at once (no dialog; PATCH working with the note Rejected), "Add a reason" (one more note) and Undo (back to Review);
// - keys on a computer: N focuses the quick add field, / opens the search, neither while a field has the focus, Escape closes the panel as before.
// H5_SHOT_DIR=<dir> saves screenshots (later-*.png).
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const NOW = new Date(2026, 10, 20, 10, 0); // Friday, local time of the browser
const local = (month, day, hour, minute = 0) => new Date(2026, month - 1, day, hour, minute).toISOString();
const AT = local(11, 19, 8);
const SHEET = '#h5-attention-sheet';

const NONE = { schedule: null, then_action: null, next_at: null, schedule_state: null, snoozed_until: null, runs: 0, last_fired_at: null, last_done_at: null };
const node = (id, title, status, order, extra = {}) => ({
  id, title, status, parent_id: null, sort_order: order, custom_status: null, result: null, priority: 'none', source: 'user', updated_at: AT, created_at: AT, ...NONE, ...extra,
});
const ITEMS = () => [
  node(1, 'Allow Bash', 'waiting_user', 90, { source: 'claude', attention_reason: 'Claude needs your permission' }),
  node(2, 'Review the release notes', 'review', 85, { source: 'claude', attention_reason: 'Claude finished. Review the result.' }),
  node(3, 'Call the bank', 'todo', 80, { schedule: { kind: 'once', at: '2026-11-20T09:30', tz: 'Asia/Taipei' }, schedule_state: 'due', last_fired_at: local(11, 20, 9, 30), runs: 1 }),
  node(4, 'Weekly review', 'todo', 70, { schedule: { kind: 'repeat', rule: { freq: 'weekly', time: '09:00', days: [1] }, tz: 'Asia/Taipei' }, schedule_state: 'due', next_at: local(11, 23, 9), runs: 3, last_fired_at: local(11, 16, 9) }),
  node(5, 'Standup notes', 'todo', 60, { schedule: { kind: 'repeat', rule: { freq: 'weekdays', time: '09:00' }, tz: 'Asia/Taipei' }, schedule_state: 'waiting', next_at: local(11, 23, 9), runs: 9 }),
  node(6, 'Buy a new keyboard', 'todo', 50),
  node(7, 'Renew the domain', 'todo', 40, { schedule: { kind: 'once', at: '2026-11-25T10:00', tz: 'Asia/Taipei' }, schedule_state: 'waiting', next_at: local(11, 25, 10) }),
  node(8, 'Check the release', 'review', 30, { source: 'claude', attention_reason: 'Ready for review' }),
];
const REMOTE_ITEMS = () => [node(1, 'Deploy the site', 'todo', 10)];

function makeWorld({ remote = false, restore = true } = {}) {
  return { remote, restore, calls: [], errors: [], tick: 0, next: 100, dbs: { '/api/attention': { items: ITEMS(), host: 'mac', instance: 'inst-local' }, '/api/remote-servers/7/attention': { items: REMOTE_ITEMS(), host: 'k01', instance: 'inst-k01' } } };
}
const stamp = world => { world.tick += 1; return new Date(2026, 10, 20, 10, 0, world.tick).toISOString(); };
const PLUS_DAY = value => new Date(Date.parse(value) + 86400000).toISOString();

// The engine's rules for the calls of this page: a recurring done keeps one row (the next time; a time that still waited is skipped), a once done ends,
// snooze and restore as services/attention.js does.
async function attention(world, base, rest, method, body, json) {
  const db = world.dbs[base];
  if (rest === '' && method === 'GET') return json({ items: db.items, host: db.host, instance_id: db.instance });
  if (rest === '' && method === 'POST') {
    const item = node(world.next++, body.title, 'todo', 1, { ...(body.schedule ? { schedule: { ...body.schedule }, schedule_state: 'waiting', next_at: new Date(body.schedule.at).toISOString() } : {}), updated_at: stamp(world), created_at: stamp(world) });
    db.items.push(item);
    return json({ ...item }, 201);
  }
  const one = rest.match(/^\/(\d+)(\/snooze|\/restore)?$/);
  if (!one) return json({ error: 'not mocked' }, 404);
  const item = db.items.find(entry => entry.id === Number(one[1]));
  if (!item) return json({ error: 'NOT_FOUND', message: 'Task not found' }, 404);
  if (!one[2] && method === 'GET') return json({ item, events: [] });
  if (!one[2] && method === 'PATCH') {
    const { activity, ...fields } = body;
    if (fields.status === 'done' && item.schedule && item.schedule.kind === 'repeat') {
      const waiting = item.schedule_state === 'waiting';
      Object.assign(item, { status: 'todo', last_done_at: local(11, 20, 10), schedule_state: 'waiting', snoozed_until: null, next_at: waiting ? PLUS_DAY(item.next_at) : item.next_at });
    } else if (fields.status === 'done' && item.schedule) {
      Object.assign(item, fields, { next_at: null, schedule_state: null, snoozed_until: null });
    } else Object.assign(item, fields);
    item.updated_at = stamp(world);
    return json({ ...item });
  }
  if (one[2] === '/snooze' && method === 'POST') {
    if (body.until === null) { if (item.snoozed_until && (!body.from || body.from === item.snoozed_until)) Object.assign(item, { snoozed_until: null, schedule_state: 'due', updated_at: stamp(world) }); return json({ ...item }); }
    Object.assign(item, { snoozed_until: new Date(body.until).toISOString(), schedule_state: 'waiting', updated_at: stamp(world) });
    return json({ ...item });
  }
  if (one[2] === '/restore' && method === 'POST') {
    if (body.from_status !== item.status || body.from_next_at !== item.next_at || body.from_schedule_state !== item.schedule_state) return json({ error: 'STATE_CHANGED', message: 'The task changed in the meantime' }, 409);
    const { from_status, from_next_at, from_schedule_state, ...to } = body; // eslint-disable-line no-unused-vars
    Object.assign(item, to, { updated_at: stamp(world) });
    return json({ ...item });
  }
  return json({ error: 'not mocked' }, 404);
}

async function serve(world, route) {
  const request = route.request();
  const url = new URL(request.url());
  const p = url.pathname;
  const method = request.method();
  const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
  if (/^\/(js|css|vendor)\//.test(p)) return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', p)) });
  if (p === '/api/system/version') return json({ engine_name: 'Air', instance_id: 'inst-local' });
  if (p === '/api/remote-servers') return json(world.remote ? [{ id: 7, name: 'K01', status: 'online', enabled: true, instance_id: 'inst-k01' }] : []);
  if (p === '/api/task-list/hidden-devices') return json({ hidden: [] });
  if (p === '/api/tasks' && method === 'GET') return json([{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login', archived_at: null }]);
  if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
  if (p === '/api/tasks/1/terminals') return json([{ terminal_id: 't1', title: 'Claude 1' }]);
  const body = request.postData() ? JSON.parse(request.postData()) : undefined;
  if (p.startsWith('/api/attention')) {
    world.calls.push({ method, path: p + url.search, body });
    return attention(world, '/api/attention', p.slice('/api/attention'.length), method, body, json);
  }
  const remote = p.match(/^\/api\/remote-servers\/7(\/.*)$/);
  if (remote) {
    const rest = remote[1];
    if (rest.startsWith('/attention')) { world.calls.push({ method, path: p + url.search, body, remote: 7 }); return attention(world, '/api/remote-servers/7/attention', rest.slice('/attention'.length), method, body, json); }
    if (rest === '/info') return json({ capabilities: ['attention:remote', 'terminal:control'] }); // an older engine: no schedules, no Later, no Undo
    if (rest === '/tasks' && method === 'GET') return json([{ id: 1, title: 'Deploy site', status: 'doing', work_dir: '/srv/site', archived_at: null }]);
    if (rest === '/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (/terminal-activity$|terminal-subagents$|\/terminals$/.test(rest)) return json(/terminals$/.test(rest) ? [] : {});
    return json({ error: 'not mocked' }, 404);
  }
  if (/terminal-activity$|terminal-subagents$/.test(p)) return json({});
  return json({ error: 'not mocked' }, 404);
}

async function openPage(browser, world, { viewport, touch = true, zh = false }) {
  const scale = SHOTS ? { deviceScaleFactor: touch ? 3 : 1 } : {};
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...scale });
  const page = await context.newPage();
  await page.clock.setFixedTime(NOW);
  page.on('pageerror', error => world.errors.push(error.message));
  await page.addInitScript(({ zh: chinese }) => {
    window.WebSocket = class {
      constructor() { this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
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
    window.openStreams = pathname => window.streams.filter(s => s.readyState === 1 && new URL(s.url, location.href).pathname === pathname);
    window.emitOn = (pathname, change) => window.openStreams(pathname).at(-1).dispatchEvent(new MessageEvent('change', { data: JSON.stringify(change) }));
    window.AudioContext = class {
      constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; }
      resume() { return Promise.resolve(); }
      createOscillator() { return { type: '', frequency: {}, connect() {}, start() {}, stop() {} }; }
      createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    };
    try { if (chinese) localStorage.setItem('ta-lang', 'zh'); } catch { /* none */ }
  }, { zh });
  await page.route(`${ORIGIN}/**`, route => serve(world, route));
  await page.goto(`${ORIGIN}/h5`);
  const how = touch ? 'tap' : 'click';
  const terminal = page.locator('#h5-tasks .h5-terminal-list[aria-label="Fix login"] .h5-terminal-main').first();
  if (!(await terminal.isVisible())) await page.locator('.h5-task-item', { hasText: 'Fix login' })[how]();
  await terminal[how]();
  await page.waitForFunction(() => innerWidth >= 900 || !document.body.classList.contains('h5-tasks-open') && Math.abs(document.getElementById('h5-app').getBoundingClientRect().left) < 0.5);
  await page.waitForFunction(() => document.getElementById('h5-attention') && window.openStreams('/api/attention/stream').length === 1);
  if (world.remote) await page.waitForFunction(() => window.openStreams('/api/remote-servers/7/attention/stream').length === 1);
  return { context, page, how };
}

async function openSheet(page, how) {
  if (how === 'click' && await page.locator('#h5-more').isVisible()) await page.locator('#h5-more').click();
  await page.locator('#h5-attention')[how]();
  await page.locator(`${SHEET} .h5-attention-panel`).waitFor({ state: 'visible' });
  await page.waitForFunction(sheet => { const el = document.querySelector(`${sheet} .h5-attention-panel`); return el && ['none', 'matrix(1, 0, 0, 1, 0, 0)'].includes(getComputedStyle(el).transform); }, SHEET);
  await page.locator(`${SHEET} .h5-attention-row`).first().waitFor();
}
const groupOf = (page, key) => page.evaluate(k => { const el = document.querySelector(`#h5-attention-body .h5-attention-row[data-key="${k}"]`); const group = el && el.closest('.h5-attention-group'); return group ? group.dataset.group : null; }, key);
const row = (page, key) => page.locator(`#h5-attention-body .h5-attention-row[data-key="${key}"]`);
const noticeText = page => page.locator('.h5-notice-action .h5-notice-message');
// The actions of a banner (phone) are in its opened view, a pull down away; those of a card (computer) show under the pointer.
async function openActions(page, how) {
  if (how === 'tap') {
    await page.waitForTimeout(450); // the banner has slid in
    if (!(await page.locator('.h5-notice-banner').count()) || (await page.locator('.h5-notice-rows').count())) return; // a capsule shows its action
    const cdp = await page.context().newCDPSession(page);
    const box = await page.locator('.h5-notice-banner').first().boundingBox();
    const from = { x: box.x + box.width / 2, y: box.y + 20 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
    for (let step = 1; step <= 6; step += 1) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x, y: from.y + step * 14 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.locator('.h5-notice-rows').waitFor();
  } else if (await page.locator('.h5-notice-card').count()) await page.locator('.h5-notice-card').first().hover();
}
const noticeButtons = async (page, how) => { await openActions(page, how); return page.locator('.h5-notice-action-button').allTextContents(); };
const calls = (world, method, test = () => true) => world.calls.filter(call => call.method === method && test(call));
const badge = page => page.locator('#h5-attention').getAttribute('aria-label');
const counts = page => page.locator('#h5-attention-counts').textContent();
const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: path.join(SHOTS, `later-${name}.png`) }); } };
// A notice's button by its English label (the label is also data-action).
const press = async (page, label, how) => { await openActions(page, how); await page.locator(`.h5-notice-action-button[data-action="${label}"]`)[how === 'tap' ? 'tap' : 'click'](); };
const menuChoices = async page => { await page.locator('#h5-attention-later .h5-attention-later-choice').first().waitFor(); return page.locator('#h5-attention-later .h5-attention-later-choice').allTextContents(); };

async function testPhone(browser) {
  const world = makeWorld();
  const { context, page, how } = await openPage(browser, world, { viewport: { width: 390, height: 844 } });
  // One count: waiting for you (1) + in review (2) + due reminders (2) = 5; the badge and the header line say the same.
  await page.waitForFunction(() => document.getElementById('h5-attention').getAttribute('aria-label') === 'Attention (5)');
  assert.equal(await page.locator('#h5-attention .h5-attention-badge .MuiBadge-badge').textContent(), '5');
  await openSheet(page, how);
  assert.equal(await counts(page), 'Needs you: 5 · Open: 8');
  // A due reminder: the "Due now" label and a 44px Later button at the right of its row; other rows have neither.
  for (const key of ['local:3', 'local:4']) {
    assert.equal(await row(page, key).locator('.h5-attention-due-now').textContent(), 'Due now');
    const box = await row(page, key).locator('.h5-attention-later-button').boundingBox();
    assert.ok(box.height >= 43.99 && box.width >= 43.99, `Later is a 44px target: ${JSON.stringify(box)}`);
    assert.ok(box.x + box.width <= 390.5, 'inside the screen');
  }
  for (const key of ['local:1', 'local:5', 'local:6', 'local:7']) assert.equal(await row(page, key).locator('.h5-attention-later-button, .h5-attention-due-now').count(), 0, key);
  await shot(page, 'list-390');

  // Later on a one-off reminder: the menu with real clock times, a choice moves it (one request), "Moved to <time>" with Undo.
  await row(page, 'local:3').locator('.h5-attention-later-button').tap();
  await page.locator('#h5-attention-later').waitFor();
  assert.deepEqual(await menuChoices(page), ['In 1 hour · 11:00', 'This evening · 18:00', 'Tomorrow · 09:00', 'Pick a time…']);
  await shot(page, 'later-menu-390');
  await page.locator('.h5-attention-later-choice[data-choice="hour"]').tap();
  await page.locator('#h5-attention-later').waitFor({ state: 'detached' });
  assert.deepEqual(calls(world, 'POST', call => /snooze/.test(call.path)).at(-1), { method: 'POST', path: '/api/attention/3/snooze', body: { until: local(11, 20, 11) } });
  assert.equal(await noticeText(page).textContent(), 'Moved to today 11:00');
  assert.deepEqual(await noticeButtons(page), ['Undo']);
  await page.waitForFunction(() => document.getElementById('h5-attention').getAttribute('aria-label') === 'Attention (4)');
  assert.equal(await groupOf(page, 'local:3'), 'scheduled', 'it waits for its new time in Scheduled');
  assert.equal(await row(page, 'local:3').locator('.h5-attention-later-button').count(), 0);
  assert.match((await row(page, 'local:3').locator('.h5-attention-schedule-text').textContent()), /later today 11:00/);
  await shot(page, 'moved-390');
  await press(page, 'Undo', how);
  await page.waitForFunction(() => document.getElementById('h5-attention').getAttribute('aria-label') === 'Attention (5)');
  assert.deepEqual(calls(world, 'POST', call => /snooze/.test(call.path)).at(-1).body, { until: null, from: local(11, 20, 11) });
  assert.equal(await groupOf(page, 'local:3'), 'todo');

  // A recurring reminder: Tomorrow 09:00; its rule stays (the schedule is not sent, no PATCH), the row waits in Recurring.
  await row(page, 'local:4').locator('.h5-attention-later-button').tap();
  await page.locator('.h5-attention-later-choice[data-choice="tomorrow"]').tap();
  await page.waitForFunction(() => document.querySelector('#h5-attention-body .h5-attention-row[data-key="local:4"]')?.closest('.h5-attention-group')?.dataset.group === 'recurring');
  assert.deepEqual(calls(world, 'POST', call => /snooze/.test(call.path)).at(-1).body, { until: local(11, 21, 9) });
  assert.equal(calls(world, 'PATCH').length, 0);
  assert.equal(await noticeText(page).textContent(), 'Moved to tomorrow 09:00');
  assert.equal(world.dbs['/api/attention'].items.find(entry => entry.id === 4).schedule.rule.freq, 'weekly');
  await press(page, 'Undo', how);
  await page.waitForFunction(() => document.querySelector('#h5-attention-body .h5-attention-row[data-key="local:4"]')?.closest('.h5-attention-group')?.dataset.group === 'todo');

  // Pick a time…: the date and time dialog; a time that has passed is refused; a good one moves the reminder.
  await row(page, 'local:4').locator('.h5-attention-later-button').tap();
  await page.locator('.h5-attention-later-choice[data-choice="pick"]').tap();
  await page.locator('#h5-attention-later-pick').waitFor();
  assert.equal(await page.locator('#h5-attention-later-pick-date').inputValue(), '2026-11-21');
  assert.equal(await page.locator('#h5-attention-later-pick-time').inputValue(), '09:00');
  await page.locator('#h5-attention-later-pick-date').fill('2026-11-19');
  assert.equal(await page.locator('#h5-attention-later-pick-confirm').isDisabled(), true, 'a time in the past cannot be chosen');
  assert.equal(await page.locator('#h5-attention-later-pick-time-helper-text').textContent(), 'Choose a time that has not passed');
  await page.locator('#h5-attention-later-pick-date').fill('2026-11-22');
  await page.locator('#h5-attention-later-pick-time').fill('15:30');
  await page.locator('#h5-attention-later-pick-confirm').tap();
  await page.locator('#h5-attention-later-pick').waitFor({ state: 'detached' });
  assert.deepEqual(calls(world, 'POST', call => /snooze/.test(call.path)).at(-1).body, { until: local(11, 22, 15, 30) });
  await press(page, 'Undo', how);
  await page.waitForFunction(() => document.querySelector('#h5-attention-body .h5-attention-row[data-key="local:4"]')?.closest('.h5-attention-group')?.dataset.group === 'todo');

  // Done with Undo: a plain task goes back with one PATCH (status and place).
  const patches = () => calls(world, 'PATCH');
  await row(page, 'local:6').locator('.h5-attention-check').tap();
  assert.deepEqual(patches().at(-1).body, { status: 'done' });
  await noticeText(page).waitFor();
  assert.equal(await noticeText(page).textContent(), 'Marked done: Buy a new keyboard');
  assert.deepEqual(await noticeButtons(page), ['Undo']);
  await shot(page, 'done-390');
  await press(page, 'Undo', how);
  await page.waitForFunction(() => document.querySelector('#h5-attention-body .h5-attention-row[data-key="local:6"]')?.dataset.status === 'todo');
  assert.deepEqual(patches().at(-1).body, { status: 'todo', sort_order: 50 });
  assert.equal(patches().length, 2, 'one request for the done, one for the Undo');

  // A recurring task that still waits: the circle skips its time; the notice names it and the next one; Undo is one restore request.
  await row(page, 'local:5').locator('.h5-attention-check').tap();
  await page.waitForFunction(() => document.querySelector('.h5-notice-action .h5-notice-message')?.textContent.startsWith('Skipped'));
  assert.equal(await noticeText(page).textContent(), 'Skipped Mon 09:00 · next Tue 09:00');
  await press(page, 'Undo', how);
  await page.waitForFunction(() => document.querySelector('#h5-attention-body .h5-attention-row[data-key="local:5"] .h5-attention-schedule-text')?.textContent.includes('next Mon'));
  const restore = calls(world, 'POST', call => /restore/.test(call.path)).at(-1);
  assert.equal(restore.path, '/api/attention/5/restore');
  assert.deepEqual(restore.body, {
    from_status: 'todo', from_next_at: local(11, 24, 9), from_schedule_state: 'waiting', status: 'todo', next_at: local(11, 23, 9), schedule_state: 'waiting', last_done_at: null,
    snoozed_until: null, attention_reason: null, sort_order: 60,
  });
  assert.equal(world.dbs['/api/attention'].items.find(entry => entry.id === 5).next_at, local(11, 23, 9));
  // A recurring task that was due: "Marked done", and Undo puts it back due.
  await row(page, 'local:4').locator('.h5-attention-check').tap();
  await page.waitForFunction(() => document.querySelector('.h5-notice-action .h5-notice-message')?.textContent.startsWith('Marked done'));
  assert.equal(await noticeText(page).textContent(), 'Marked done: Weekly review');
  await press(page, 'Undo', how);
  await page.waitForFunction(() => document.querySelector('#h5-attention-body .h5-attention-row[data-key="local:4"] .h5-attention-due-now'));
  assert.equal(calls(world, 'POST', call => /restore/.test(call.path)).at(-1).body.schedule_state, 'due');
  assert.equal(await badge(page), 'Attention (5)');

  // Reject at once: no dialog, the note Rejected; the notice offers Add a reason and Undo.
  await row(page, 'local:2').locator('.h5-attention-action[data-action="reject"]').tap();
  await page.waitForFunction(() => document.querySelector('.h5-notice-action .h5-notice-message')?.textContent.startsWith('Rejected'));
  assert.equal(await page.locator('#h5-attention-reject').count(), 0, 'no dialog asks first');
  assert.deepEqual(patches().at(-1).body, { status: 'working', attention_reason: null, activity: { kind: 'note', text: 'Rejected' } });
  assert.equal(await noticeText(page).textContent(), 'Rejected: Review the release notes');
  assert.deepEqual(await noticeButtons(page), ['Add a reason', 'Undo']);
  await shot(page, 'reject-390');
  await press(page, 'Add a reason', how);
  await page.locator('#h5-attention-reject').waitFor();
  assert.equal(await page.locator('#h5-attention-reject-confirm').isDisabled(), true, 'a reason is needed');
  await page.locator('#h5-attention-reject-reason').fill('Too long');
  await page.locator('#h5-attention-reject-confirm').tap();
  await page.locator('#h5-attention-reject').waitFor({ state: 'detached' });
  assert.deepEqual(patches().at(-1).body, { activity: { kind: 'note', text: 'Rejected: Too long' } });
  // Undo of another one: back in Review, with a note.
  await row(page, 'local:8').locator('.h5-attention-action[data-action="reject"]').tap();
  await page.waitForFunction(() => document.querySelector('.h5-notice-action .h5-notice-message')?.textContent === 'Rejected: Check the release');
  await press(page, 'Undo', how);
  await page.waitForFunction(() => document.querySelector('#h5-attention-body .h5-attention-row[data-key="local:8"]')?.dataset.status === 'review');
  assert.deepEqual(patches().at(-1).body, { status: 'review', attention_reason: 'Ready for review', activity: { kind: 'note', text: 'Reject undone' } });

  // Quick add with a time: a phone's round + opens the add sheet, which has the same field and chip.
  await page.evaluate(() => { document.getElementById('h5-attention-body').scrollTop = 0; }); await page.waitForFunction(() => document.getElementById('h5-attention-fab').dataset.shown === 'true'); await page.locator('#h5-attention-fab').tap();
  await page.locator('#h5-attention-add-sheet #h5-attention-add-input').waitFor({ state: 'visible' });
  const chip = page.locator('#h5-attention-when');
  assert.equal(await chip.textContent(), 'When: None');
  await page.locator('#h5-attention-add-input').fill('Pay the rent');
  await chip.tap();
  assert.deepEqual(await page.locator('#h5-attention-when-menu .h5-attention-when-choice').allTextContents(), ['None', 'Today 18:00', 'Tomorrow 09:00', 'Pick…']);
  await shot(page, 'when-menu-390');
  await page.locator('.h5-attention-when-choice[data-choice="tomorrow"]').tap();
  assert.equal(await chip.textContent(), 'When: Tomorrow 09:00');
  await page.locator('#h5-attention-add').tap();
  await page.waitForFunction(() => document.querySelector('.h5-notice-action .h5-notice-message')?.textContent === 'Added: Pay the rent');
  const created = calls(world, 'POST', call => call.path === '/api/attention').at(-1);
  assert.equal(created.body.title, 'Pay the rent');
  assert.equal(created.body.schedule.kind, 'once');
  assert.equal(created.body.schedule.at, '2026-11-21T09:00');
  assert.ok(typeof created.body.schedule.tz === 'string' && created.body.schedule.tz.length > 0, 'the time is in this device\'s zone');
  await page.locator('#h5-attention-add-sheet').waitFor({ state: 'detached' }); // an add closes the sheet
  await page.evaluate(() => { document.getElementById('h5-attention-body').scrollTop = 0; }); await page.waitForFunction(() => document.getElementById('h5-attention-fab').dataset.shown === 'true'); await page.locator('#h5-attention-fab').tap();
  await page.locator('#h5-attention-add-input').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-attention-add-input').inputValue(), '', 'the field is empty after an add');
  assert.equal(await chip.textContent(), 'When: None');
  await page.locator('#h5-attention-add-sheet > .MuiBackdrop-root').tap({ position: { x: 195, y: 100 } });
  await page.locator('#h5-attention-add-sheet').waitFor({ state: 'detached' });
  assert.equal(await groupOf(page, 'local:100'), 'scheduled', 'it waits in Scheduled until then');
  assert.deepEqual(await noticeButtons(page), ['Edit']);
  await press(page, 'Edit', how);
  await page.locator('#h5-attention-edit').waitFor();
  assert.equal(await page.locator('#h5-attention-edit-name').inputValue(), 'Pay the rent', 'Edit opens the edit view of the task just added');
  await page.keyboard.press('Escape');
  await page.locator('#h5-attention-edit').waitFor({ state: 'hidden' });
  // Without a time the body has no schedule; Today 18:00 is a choice while it lies ahead.
  await page.evaluate(() => { document.getElementById('h5-attention-body').scrollTop = 0; }); await page.waitForFunction(() => document.getElementById('h5-attention-fab').dataset.shown === 'true'); await page.locator('#h5-attention-fab').tap();
  await page.locator('#h5-attention-add-input').waitFor({ state: 'visible' });
  await page.locator('#h5-attention-add-input').fill('Plain task');
  await page.locator('#h5-attention-add').tap();
  await page.locator('#h5-attention-add-sheet').waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.querySelector('.h5-notice-action .h5-notice-message')?.textContent === 'Added: Plain task');
  assert.deepEqual(calls(world, 'POST', call => call.path === '/api/attention').at(-1).body, { title: 'Plain task' });
  await page.evaluate(() => { document.getElementById('h5-attention-body').scrollTop = 0; }); await page.waitForFunction(() => document.getElementById('h5-attention-fab').dataset.shown === 'true'); await page.locator('#h5-attention-fab').tap();
  await page.locator('#h5-attention-add-input').waitFor({ state: 'visible' });
  await chip.tap();
  await page.locator('.h5-attention-when-choice[data-choice="today"]').tap();
  assert.equal(await chip.textContent(), 'When: Today 18:00');
  await chip.tap();
  await page.locator('.h5-attention-when-choice[data-choice="pick"]').tap();
  await page.locator('#h5-attention-when-pick-date').fill('2026-11-24');
  await page.locator('#h5-attention-when-pick-time').fill('08:15');
  await page.locator('#h5-attention-when-pick-confirm').tap();
  assert.equal(await chip.textContent(), 'When: Tue 08:15');
  await chip.tap();
  await page.locator('.h5-attention-when-choice[data-choice="none"]').tap();
  assert.equal(await chip.textContent(), 'When: None');
  assert.deepEqual(world.errors, []);
  await context.close();
}

// The toast of a reminder that comes due: Open, Later and Done, also while the panel is closed.
async function testToast(browser) {
  const world = makeWorld();
  const { context, page, how } = await openPage(browser, world, { viewport: { width: 390, height: 844 } });
  const due = (id, extra = {}) => {
    const item = { ...world.dbs['/api/attention'].items.find(entry => entry.id === id), schedule_state: 'due', last_fired_at: local(11, 20, 10), updated_at: stamp(world), ...extra };
    Object.assign(world.dbs['/api/attention'].items.find(entry => entry.id === id), item);
    return page.evaluate(change => window.emitOn('/api/attention/stream', change), { kind: 'updated', item, previous: null, scheduled_due: true, event: { type: 'scheduled', actor: 'schedule' } });
  };
  await due(7);
  await page.waitForFunction(() => document.querySelector('.h5-notice-action .h5-notice-title')?.textContent === 'Due now · Renew the domain');
  assert.deepEqual(await noticeButtons(page, how), ['Open', 'Later', 'Done']);
  assert.equal(await page.locator(SHEET).count(), 0, 'the panel is not open');
  assert.equal(await badge(page), 'Attention (6)', 'the new due reminder is in the one count');
  await shot(page, 'toast-390');
  // Later: the menu opens under the toast (the panel stays closed); a choice moves it.
  await press(page, 'Later', how);
  await page.locator('#h5-attention-later').waitFor();
  assert.equal(await page.locator(SHEET).count(), 0);
  assert.deepEqual(await menuChoices(page), ['In 1 hour · 11:00', 'This evening · 18:00', 'Tomorrow · 09:00', 'Pick a time…']);
  await page.locator('.h5-attention-later-choice[data-choice="evening"]').tap();
  await page.waitForFunction(() => document.querySelector('.h5-notice-action .h5-notice-message')?.textContent === 'Moved to today 18:00');
  assert.deepEqual(calls(world, 'POST', call => /snooze/.test(call.path)).at(-1).body, { until: local(11, 20, 18) });
  assert.equal(await badge(page), 'Attention (5)');
  // Open: the panel opens on that task's edit view.
  await press(page, 'Undo', how);
  await due(7, { snoozed_until: null });
  await page.waitForFunction(() => document.querySelector('.h5-notice-action .h5-notice-title')?.textContent === 'Due now · Renew the domain');
  await press(page, 'Open', how);
  await page.locator('#h5-attention-edit').waitFor();
  assert.equal(await page.locator(`${SHEET} .h5-attention-panel`).isVisible(), true);
  await page.keyboard.press('Escape');
  await page.locator('#h5-attention-edit').waitFor({ state: 'hidden' });
  // Done: marks it done and says so with Undo.
  await page.evaluate(() => window.H5UI.actions.closeAttention());
  await due(7, { status: 'todo' });
  await page.waitForFunction(() => document.querySelector('.h5-notice-action .h5-notice-title')?.textContent === 'Due now · Renew the domain');
  await press(page, 'Done', how);
  await page.waitForFunction(() => document.querySelector('.h5-notice-action .h5-notice-message')?.textContent === 'Marked done: Renew the domain');
  assert.deepEqual(calls(world, 'PATCH').at(-1).body, { status: 'done' });
  assert.deepEqual(await noticeButtons(page), ['Undo']);
  await press(page, 'Undo', how);
  await page.waitForFunction(() => window.H5UI.get().attention.items.find(item => item.id === 7).status === 'todo');
  const restore = calls(world, 'POST', call => /restore/.test(call.path)).at(-1);
  assert.equal(restore.body.schedule_state, 'due');
  assert.equal(restore.body.from_status, 'done');
  assert.deepEqual(world.errors, []);
  await context.close();
}

// An older engine: no Later button, no When chip, a done without Undo for its scheduled tasks.
async function testOlderEngine(browser) {
  const world = makeWorld({ remote: true });
  const { context, page, how } = await openPage(browser, world, { viewport: { width: 390, height: 844 } });
  await openSheet(page, how);
  await page.evaluate(() => { document.getElementById('h5-attention-body').scrollTop = 0; }); await page.waitForFunction(() => document.getElementById('h5-attention-fab').dataset.shown === 'true'); await page.locator('#h5-attention-fab').tap(); // the add sheet has the engine select and the chip
  await page.locator('#h5-attention-add-on').selectOption({ label: 'on K01' });
  assert.equal(await page.locator('#h5-attention-when').count(), 0, 'no chip on an engine without attention:schedule');
  await page.locator('#h5-attention-add-on').selectOption({ index: 0 });
  assert.equal(await page.locator('#h5-attention-when').count(), 1);
  await page.locator('#h5-attention-add-sheet > .MuiBackdrop-root').tap({ position: { x: 195, y: 100 } });
  await page.locator('#h5-attention-add-sheet').waitFor({ state: 'detached' });
  // The remote engine's plain task: Undo is a PATCH; the notice is the same.
  await row(page, 'remote:7:1').locator('.h5-attention-check').tap();
  await page.waitForFunction(() => document.querySelector('.h5-notice-action .h5-notice-message')?.textContent === 'Marked done: Deploy the site');
  await press(page, 'Undo', how);
  await page.waitForFunction(() => document.querySelector('#h5-attention-body .h5-attention-row[data-key="remote:7:1"]')?.dataset.status === 'todo');
  assert.deepEqual(world.calls.filter(call => call.remote === 7 && call.method === 'PATCH').map(call => call.body), [{ status: 'done' }, { status: 'todo', sort_order: 10 }]);
  assert.deepEqual(world.errors, []);
  await context.close();
}

async function testComputer(browser) {
  const world = makeWorld();
  const { context, page, how } = await openPage(browser, world, { viewport: { width: 1440, height: 900 }, touch: false });
  await openSheet(page, how);
  await shot(page, 'list-1440');
  // The Later menu on a computer: a mouse opens it at the button; Escape closes it and leaves the panel open.
  await row(page, 'local:3').locator('.h5-attention-later-button').click();
  await page.locator('#h5-attention-later').waitFor();
  await shot(page, 'later-menu-1440');
  await page.keyboard.press('Escape');
  await page.locator('#h5-attention-later').waitFor({ state: 'detached' });
  assert.equal(await page.locator(`${SHEET} .h5-attention-panel`).isVisible(), true);
  // N focuses the quick add field; / opens the search; neither while a field has the focus; Escape closes the panel as before.
  const active = () => page.evaluate(() => document.activeElement && (document.activeElement.id || document.activeElement.tagName));
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press('n');
  assert.equal(await active(), 'h5-attention-add-input');
  await page.keyboard.type('n/');
  assert.equal(await page.locator('#h5-attention-add-input').inputValue(), 'n/', 'typed in the field: no shortcut');
  assert.equal(await page.locator('#h5-attention-search-view').count(), 0);
  await page.locator('#h5-attention-add-input').fill('');
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press('/');
  await page.locator('#h5-attention-search-view').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#h5-attention-search-view').waitFor({ state: 'detached' });
  assert.equal(await page.locator(`${SHEET} .h5-attention-panel`).isVisible(), true, 'Escape closed the search only');
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press('Control+n');
  assert.notEqual(await active(), 'h5-attention-add-input', 'a key with Control is left alone');
  await page.locator('#h5-attention-search').focus();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.H5UI.get().attention.open === false);
  // Closed: the keys do nothing.
  await page.keyboard.press('/');
  assert.equal(await page.locator('#h5-attention-search-view').count(), 0);
  assert.deepEqual(world.errors, []);
  await context.close();
}

async function testChinese(browser) {
  const world = makeWorld();
  const { context, page, how } = await openPage(browser, world, { viewport: { width: 390, height: 844 }, zh: true });
  await openSheet(page, how);
  await row(page, 'local:6').locator('.h5-attention-check').tap();
  await page.waitForFunction(() => document.querySelector('.h5-notice-action .h5-notice-message')?.textContent.includes('\u5df2\u6807\u8bb0\u5b8c\u6210'));
  assert.equal(await noticeText(page).textContent(), '\u5df2\u6807\u8bb0\u5b8c\u6210\uff1aBuy a new keyboard');
  assert.equal(await row(page, 'local:3').locator('.h5-attention-later-button').textContent(), '\u7a0d\u540e');
  await page.evaluate(() => { document.getElementById('h5-attention-body').scrollTop = 0; }); await page.waitForFunction(() => document.getElementById('h5-attention-fab').dataset.shown === 'true'); await page.locator('#h5-attention-fab').tap();
  assert.equal(await page.locator('#h5-attention-when').textContent(), '\u65f6\u95f4\uff1a\u65e0');
  await page.locator('#h5-attention-add-sheet > .MuiBackdrop-root').tap({ position: { x: 195, y: 100 } });
  await page.locator('#h5-attention-add-sheet').waitFor({ state: 'detached' });
  await row(page, 'local:3').locator('.h5-attention-later-button').tap();
  assert.deepEqual(await menuChoices(page), ['1 \u5c0f\u65f6\u540e · 11:00', '\u4eca\u665a · 18:00', '\u660e\u5929 · 09:00', '\u9009\u62e9\u65f6\u95f4…']);
  assert.deepEqual(world.errors, []);
  await context.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    for (const [name, run] of [['phone 390 touch', testPhone], ['the toast of a due reminder', testToast], ['an older engine', testOlderEngine], ['computer 1440 mouse', testComputer], ['Chinese', testChinese]]) {
      await run(browser);
      console.log(`  ${name}: ok`);
    }
    console.log('h5 attention later browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
