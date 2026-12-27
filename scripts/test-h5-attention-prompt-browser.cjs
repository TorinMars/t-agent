// Prompt schedules on the page (scripts/h5-shell/Attention.jsx, attention-schedule.mjs; "The frequency warning", "Pause" and "Delivering a prompt" in
// docs/design/attention-prompt-schedules.md), in real Chromium with the API mocked by Playwright routes and a fixed clock (Friday 2026-11-20 10:00 local):
// - the list: the mark of a frequent prompt with its tooltip text, "Paused" in the row line with Resume, Pause on the other recurring rows, the line
//   "Waiting for the session to be idle (up to HH:mm)" with Stop waiting;
// - the edit view: the live warning under the rule when Every N minutes makes a prompt run more than 24 times a day, "This prompt runs often" with
//   Cancel / Save anyway at Save (the PATCH carries the acknowledgement and the wait), the notice with "I understand" until acknowledged, Pause / Resume
//   and Stop waiting in the edit view;
// - phone 390 touch and computer 1440 mouse, and Chinese.
// H5_SHOT_DIR=<dir> saves screenshots (prompt-*.png).
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { openAttention } = require('./h5-phone-nav.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const NOW = new Date(2026, 10, 20, 10, 0);
const AT = new Date(2026, 10, 19, 8, 0).toISOString();
const local = (month, day, hour, minute = 0) => new Date(2026, month - 1, day, hour, minute).toISOString();
const SHEET = '#h5-attention-sheet';
const NONE = { schedule: null, then_action: null, next_at: null, schedule_state: null, runs: 0, last_fired_at: null, last_done_at: null };
const node = (id, title, status, order, extra = {}) => ({ id, title, status, parent_id: null, sort_order: order, custom_status: null, result: null, priority: 'none', source: 'user', updated_at: AT, created_at: AT, ...NONE, ...extra });
const every = (freq, interval) => ({ kind: 'repeat', rule: { freq, interval }, tz: 'Asia/Taipei' });
const daily = time => ({ kind: 'repeat', rule: { freq: 'daily', time }, tz: 'Asia/Taipei' });
const prompt = (extra = {}) => ({ kind: 'prompt', task_id: '1', terminal_id: 't1', text: 'Check the build', ...extra });
const WARNING = 'This prompt runs 144 times a day. Each run is a model turn that uses tokens, and frequent runs make the conversation compact its context again and again. A script schedule may suit better.';

const ITEMS = () => [
  node(1, 'Often prompt', 'todo', 90, { schedule: every('minutes', 10), schedule_state: 'waiting', next_at: local(11, 20, 10, 10), then_action: prompt() }),
  node(2, 'Nightly check', 'todo', 80, { schedule: daily('02:00'), schedule_state: 'paused', next_at: null, then_action: prompt() }),
  node(3, 'Morning prompt', 'working', 70, { schedule: daily('09:30'), schedule_state: 'due', next_at: local(11, 21, 9, 30), last_fired_at: local(11, 20, 9, 30), wait_until: local(11, 20, 10, 30), then_action: prompt() }),
  node(4, 'Hourly prompt', 'todo', 60, { schedule: every('hours', 1), schedule_state: 'waiting', next_at: local(11, 20, 11), then_action: prompt({ frequency_ack_at: AT }) }),
  node(5, 'Plain reminder', 'todo', 50, { schedule: daily('08:00'), schedule_state: 'waiting', next_at: local(11, 21, 8) }),
];
function makeWorld() {
  return { calls: [], errors: [], items: ITEMS() };
}
const previewOf = schedule => {
  const rule = schedule.rule || {};
  if (rule.freq === 'minutes' || rule.freq === 'hours') {
    const step = (rule.freq === 'minutes' ? 1 : 60) * rule.interval;
    return { next: [1, 2, 3].map(n => new Date(NOW.getTime() + n * step * 60000).toISOString()), text: `Every ${rule.interval} ${rule.freq}` };
  }
  const [h, m] = (rule.time || '09:00').split(':').map(Number);
  return { next: [1, 2, 3].map(add => new Date(2026, 10, 20 + add, h, m).toISOString()), text: `Every day at ${rule.time}` };
};
function attention(world, rest, method, body, json) {
  if (rest === '' && method === 'GET') return json({ items: world.items, host: 'mac', instance_id: 'inst-local' });
  if (rest === '/schedule/preview') return json(previewOf(body.schedule));
  const step = rest.match(/^\/(\d+)\/(pause|resume|stop-waiting)$/);
  if (step && method === 'POST') {
    const item = world.items.find(entry => entry.id === Number(step[1]));
    const stamp = { updated_at: new Date(Date.now() + 1000).toISOString() };
    if (step[2] === 'pause') Object.assign(item, { schedule_state: 'paused', next_at: null, paused_at: stamp.updated_at }, stamp);
    if (step[2] === 'resume') Object.assign(item, { schedule_state: 'waiting', next_at: local(11, 21, 2), paused_at: null }, stamp);
    if (step[2] === 'stop-waiting') Object.assign(item, { status: 'waiting_user', wait_until: null, attention_reason: 'Waiting was stopped at 10:00; the prompt was not sent' }, stamp);
    return json({ ...item });
  }
  const one = rest.match(/^\/(\d+)$/);
  if (!one) return json({ error: 'not mocked' }, 404);
  const item = world.items.find(entry => entry.id === Number(one[1]));
  if (method === 'GET') return json({ item, events: [] });
  if (method === 'PATCH') {
    const patch = { ...body };
    if (body.then_action && body.then_action.frequency_ack_at) patch.then_action = { ...body.then_action, frequency_ack_at: new Date(NOW).toISOString() };
    Object.assign(item, patch, { updated_at: new Date(Date.now() + 1000).toISOString() });
    if (body.schedule) Object.assign(item, { schedule_state: 'waiting', next_at: previewOf(body.schedule).next[0] });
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
  if (p === '/api/remote-servers') return json([]);
  if (p === '/api/task-list/hidden-devices') return json({ hidden: [] });
  if (p === '/api/tasks' && method === 'GET') return json([{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login', archived_at: null }]);
  if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
  if (p === '/api/tasks/1/terminals') return json([{ terminal_id: 't1', title: 'Claude 1' }]);
  const body = request.postData() ? JSON.parse(request.postData()) : undefined;
  if (p.startsWith('/api/attention')) {
    world.calls.push({ method, path: p + url.search, body });
    return attention(world, p.slice('/api/attention'.length), method, body, json);
  }
  if (/terminal-activity$|terminal-subagents$/.test(p)) return json({});
  return json({ error: 'not mocked' }, 404);
}
async function openPage(browser, world, { viewport, touch = true, zh = false }) {
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}) });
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
    window.AudioContext = class { constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; } resume() { return Promise.resolve(); } createOscillator() { return { type: '', frequency: {}, connect() {}, start() {}, stop() {} }; } createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; } };
    try { if (chinese) localStorage.setItem('ta-lang', 'zh'); } catch { /* none */ }
  }, { zh });
  await page.route(`${ORIGIN}/**`, route => serve(world, route));
  await page.addInitScript(() => { if (!localStorage.getItem('h5-attention-view')) localStorage.setItem('h5-attention-view', 'all'); }); // the List view, not the Desk
  await page.goto(`${ORIGIN}/h5`);
  const how = touch ? 'tap' : 'click';
  const terminal = page.locator('#h5-tasks .h5-terminal-list[data-task="local|1"] .h5-terminal-main').first();
  if (!(await terminal.isVisible())) await page.locator('.h5-task-item', { hasText: 'Fix login' })[how]();
  await terminal[how]();
  await page.waitForFunction(() => innerWidth >= 900 || !document.body.classList.contains('h5-tasks-open') && Math.abs(document.getElementById('h5-app').getBoundingClientRect().left) < 0.5);
  await page.waitForFunction(() => window.H5UI && window.openStreams('/api/attention/stream').length === 1);
  return { context, page };
}
async function openSheet(page, how) {
  if (how === 'click' && await page.locator('#h5-more').isVisible()) await page.locator('#h5-more').click();
  await openAttention(page, how);
  await page.locator('#h5-more-menu .MuiBackdrop-root').waitFor({ state: 'hidden' });
  await page.locator(`${SHEET} .h5-attention-panel`).waitFor({ state: 'visible' });
  await page.locator(`${SHEET} .h5-attention-row`).first().waitFor();
}
const row = (page, key) => page.locator(`#h5-attention-body .h5-attention-row[data-key="${key}"]`);
const lineOf = async (page, key) => (await row(page, key).locator('.h5-attention-schedule-text').textContent()).replace(/\s+/g, ' ');
const notice = page => page.locator('.h5-notice .h5-notice-message');
const last = (world, method, test = () => true) => world.calls.filter(call => call.method === method && test(call)).at(-1);
async function editView(page, key, how) {
  await row(page, key).locator('.h5-attention-open')[how]();
  await page.locator('#h5-attention-edit').waitFor();
  await page.locator('#h5-attention-schedule').waitFor();
}

async function run(browser, { viewport, touch, zh = false }) {
  const how = touch ? 'tap' : 'click';
  const world = makeWorld();
  const { context, page } = await openPage(browser, world, { viewport, touch, zh });
  await openSheet(page, how);
  if (zh) {
    // The words of the new rows are translated; the numbers and the names stay.
    assert.equal(await row(page, 'local:2').locator('.h5-attention-action').first().textContent(), '\u6062\u590d');
    assert.match(await row(page, 'local:3').locator('.h5-attention-waiting').textContent(), /^\u6b63\u5728\u7b49\u4f1a\u8bdd\u7a7a\u95f2\uff08\u6700\u591a\u7b49\u5230 \d\d:\d\d\uff09$/);
    assert.equal(await row(page, 'local:1').locator('.h5-attention-frequent').getAttribute('aria-label'), '\u8fd9\u6761\u63d0\u793a\u8bcd\u6bcf\u5929\u8fd0\u884c 144 \u6b21\u3002\u6bcf\u6b21\u8fd0\u884c\u90fd\u662f\u4e00\u8f6e\u6a21\u578b\u5bf9\u8bdd\uff0c\u4f1a\u6d88\u8017 token\uff0c\u9891\u7e41\u8fd0\u884c\u8fd8\u4f1a\u8ba9\u5bf9\u8bdd\u4e00\u6b21\u53c8\u4e00\u6b21\u538b\u7f29\u4e0a\u4e0b\u6587\u3002\u5b9a\u65f6\u811a\u672c\u53ef\u80fd\u66f4\u5408\u9002\u3002');
    assert.deepEqual(world.errors, []);
    await context.close();
    return;
  }

  // The marks and lines of the list.
  assert.equal(await row(page, 'local:1').locator('.h5-attention-frequent').getAttribute('aria-label'), WARNING, 'a frequent prompt has the mark with the sentence of the engine');
  assert.equal(await row(page, 'local:4').locator('.h5-attention-frequent').count(), 0, 'every hour is not frequent');
  assert.equal(await row(page, 'local:5').locator('.h5-attention-frequent').count(), 0, 'a reminder never is');
  assert.equal(await lineOf(page, 'local:2'), 'Every day 02:00 · Paused · sends a prompt to Claude 1'.replace('Claude 1', await row(page, 'local:2').locator('.h5-attention-schedule-session').textContent()));
  assert.deepEqual(await row(page, 'local:2').locator('.h5-attention-action').allTextContents(), ['Resume']);
  assert.deepEqual(await row(page, 'local:1').locator('.h5-attention-action').allTextContents(), ['Pause']);
  assert.match(await row(page, 'local:3').locator('.h5-attention-waiting').textContent(), /^Waiting for the session to be idle \(up to \d\d:\d\d\)$/);
  assert.deepEqual(await row(page, 'local:3').locator('.h5-attention-action').allTextContents(), ['Stop waiting']);

  // Pause, Resume, Stop waiting from the rows.
  await row(page, 'local:1').locator('.h5-attention-action[data-action="pause"]')[how]();
  await notice(page).filter({ hasText: 'Paused' }).first().waitFor();
  assert.equal(last(world, 'POST', call => call.path.endsWith('/pause')).path, '/api/attention/1/pause');
  await page.waitForFunction(() => /Paused/.test((document.querySelector('.h5-attention-row[data-key="local:1"] .h5-attention-schedule-text') || {}).textContent || ''));
  await row(page, 'local:2').locator('.h5-attention-action[data-action="resume"]')[how]();
  await page.waitForFunction(() => !/Paused/.test((document.querySelector('.h5-attention-row[data-key="local:2"] .h5-attention-schedule-text') || {}).textContent || 'Paused'));
  assert.equal(last(world, 'POST', call => call.path.endsWith('/resume')).path, '/api/attention/2/resume');
  await row(page, 'local:3').locator('.h5-attention-action[data-action="stop-waiting"]')[how]();
  await page.waitForFunction(() => !document.querySelector('.h5-attention-row[data-key="local:3"] .h5-attention-waiting'));
  assert.equal(last(world, 'POST', call => call.path.endsWith('/stop-waiting')).path, '/api/attention/3/stop-waiting');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `prompt-list-${viewport.width}.png`) });

  // The notice of a frequent prompt nobody acknowledged: "I understand" sends the saved action with the acknowledgement; the mark stays.
  await editView(page, 'local:1', how);
  const frequent = page.locator('#h5-attention-edit-frequent');
  assert.equal((await frequent.textContent()).includes(WARNING), true);
  assert.equal(await page.locator('#h5-attention-schedule-frequent').textContent(), WARNING, 'the live line under the rule');
  await page.locator('#h5-attention-edit-frequent-ack')[how]();
  await frequent.waitFor({ state: 'detached' });
  const ack = last(world, 'PATCH');
  assert.equal(ack.path, '/api/attention/1');
  assert.deepEqual(Object.keys(ack.body), ['then_action']);
  assert.equal(typeof ack.body.then_action.frequency_ack_at, 'string');
  assert.equal(ack.body.then_action.text, 'Check the build');
  assert.equal(await page.locator('#h5-attention-schedule-frequent').count(), 1, 'the line under the rule stays');
  // Pause / Resume of the edit view.
  // The row Pause above made this task paused: the edit view says so and offers Resume; Resume gives Pause back.
  assert.equal(await page.locator('#h5-attention-edit-schedule-state').innerText().then(text => text.includes('Paused')), true);
  await page.locator('.h5-attention-edit-schedule-action[data-action="resume"]')[how]();
  await page.waitForFunction(() => /^Pause$/.test((document.querySelector('.h5-attention-edit-schedule-action') || {}).textContent || ''));
  assert.equal(last(world, 'POST', call => call.path.endsWith('/resume')).path, '/api/attention/1/resume');
  await page.locator('#h5-attention-edit-close')[how]();
  await page.locator('#h5-attention-edit').waitFor({ state: 'hidden' });

  // Edit "Hourly prompt" (acknowledged, every hour) to every 10 minutes: the line under the rule appears; Save asks; Cancel keeps the form.
  await editView(page, 'local:4', how);
  assert.equal(await page.locator('#h5-attention-schedule-frequent').count(), 0);
  assert.equal(await page.locator('#h5-attention-edit-frequent').count(), 0);
  assert.equal(await page.locator('#h5-attention-then-wait').inputValue(), '30', 'the default wait');
  await page.locator('#h5-attention-repeat-freq').selectOption('minutes');
  await page.locator('#h5-attention-repeat-sub-interval').fill('10');
  await page.locator('#h5-attention-schedule-frequent').waitFor();
  assert.equal(await page.locator('#h5-attention-schedule-frequent').textContent(), WARNING);
  await page.locator('#h5-attention-then-wait').fill('5');
  const patches = world.calls.filter(call => call.method === 'PATCH').length;
  await page.locator('#h5-attention-edit-save')[how]();
  await page.locator('#h5-confirm').waitFor();
  assert.equal(await page.locator('#h5-confirm-title').textContent(), 'This prompt runs often');
  assert.equal(await page.locator('#h5-confirm .h5-confirm-line').textContent(), WARNING);
  assert.deepEqual(await page.locator('#h5-confirm button').allTextContents(), ['Cancel', 'Save anyway']);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `prompt-confirm-${viewport.width}.png`) });
  await page.locator('#h5-confirm-cancel')[how]();
  await page.locator('#h5-confirm').waitFor({ state: 'hidden' });
  assert.equal(world.calls.filter(call => call.method === 'PATCH').length, patches, 'Cancel sends nothing');
  assert.equal(await page.locator('#h5-attention-repeat-sub-interval').inputValue(), '10', 'the form is as it was');
  await page.locator('#h5-attention-edit-save')[how]();
  await page.locator('#h5-confirm').waitFor();
  await page.locator('#h5-confirm-accept')[how]();
  await page.locator('#h5-attention-edit').waitFor({ state: 'hidden' });
  const saved = last(world, 'PATCH');
  assert.deepEqual(saved.body.schedule, { kind: 'repeat', rule: { freq: 'minutes', interval: 10 } });
  assert.equal(saved.body.then_action.busy_wait_min, 5);
  assert.equal(typeof saved.body.then_action.frequency_ack_at, 'string', 'Save anyway is the acknowledgement');

  // A change of the text of an acknowledged frequent prompt asks nothing.
  await editView(page, 'local:4', how);
  await page.locator('#h5-attention-then-prompt').fill('Check the build again');
  const before = world.calls.filter(call => call.method === 'PATCH').length;
  await page.locator('#h5-attention-edit-save')[how]();
  await page.locator('#h5-attention-edit').waitFor({ state: 'hidden' });
  assert.equal(world.calls.filter(call => call.method === 'PATCH').length, before + 1);
  assert.equal(await page.locator('#h5-confirm').count() === 0 || !(await page.locator('#h5-confirm').isVisible()), true);
  assert.deepEqual(world.errors, []);
  await context.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    await run(browser, { viewport: { width: 390, height: 844 }, touch: true });
    console.log('  phone 390 touch: ok');
    await run(browser, { viewport: { width: 1440, height: 900 }, touch: false });
    console.log('  computer 1440 mouse: ok');
    await run(browser, { viewport: { width: 390, height: 844 }, touch: true, zh: true });
    console.log('  Chinese: ok');
    console.log('h5 attention prompt browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
