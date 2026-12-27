// The Runs section of the T-Attention edit view (scripts/h5-shell/AttentionRuns.jsx, attention-runs.mjs; "Run records" in
// docs/design/page-attention.md), in real Chromium with the runs API mocked by Playwright routes, a fake EventSource per stream and a fixed clock:
// - every outcome (running with its spinner, ok, failed, stopped, skipped, busy) with its dot colour, time, kind, outcome text, duration and summary,
//   newest first; no section for a task without a schedule or action;
// - the log of a script run: opened on demand, monospace, at most 240px high, wrapped, the "Output was cut" caption, Copy log and Download;
// - "Show more" (the page before the oldest record), the refresh button, a live refresh when the item's run fields change on the stream, and Run now
//   of the panel ("Run again") reading the list again;
// - a script that runs in the background (every 10 minutes, no terminal): its schedule fields have an interval and no clock time, its running record shows the
//   log so far and reads it again, "Log removed" on a record whose log the retention rule removed, and the "Failed only" chip;
// - the empty state, the owner offline (409 ATTENTION_OWNER_OFFLINE), an engine that answers 501 or lacks `attention:runs` (no section, no request);
// - a linked engine through the remote proxy; phone 390x844 touch (44px targets, nothing wider than the screen) and computer 1440x900 mouse.
// CHROME_PATH=<chrome> picks the browser; H5_SHOT_DIR=<dir> saves screenshots (runs-*.png).
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { openAttention } = require('./h5-phone-nav.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const NOW = new Date(2026, 10, 30, 10, 0);
const AT = new Date(2026, 10, 29, 8, 0).toISOString();
const local = (month, day, hour, minute = 0) => new Date(2026, month - 1, day, hour, minute).toISOString();
const SHEET = '#h5-attention-sheet';
const EDIT = '#h5-attention-edit';

const NONE = { schedule: null, then_action: null, next_at: null, schedule_state: null, runs: 0, last_fired_at: null, last_done_at: null };
const node = (id, title, status, order, extra = {}) => ({
  id, title, status, parent_id: null, sort_order: order, custom_status: null, result: null, priority: 'none', source: 'user', updated_at: AT, created_at: AT, ...NONE, ...extra,
});
const repeat = (freq, time) => ({ kind: 'repeat', rule: { freq, time }, tz: 'Asia/Taipei' });
const SCRIPT = { kind: 'script', task_id: '1', script: './backup.sh', timeout_min: 30 };
const LOCAL_ITEMS = () => [
  node(1, 'Release 2.0', 'todo', 90),
  node(2, 'Nightly backup', 'todo', 80, { schedule: repeat('daily', '03:00'), schedule_state: 'waiting', next_at: local(12, 1, 3), last_fired_at: local(11, 30, 3), runs: 30, then_action: SCRIPT }),
  node(3, 'Nightly check', 'todo', 70, { schedule: repeat('daily', '02:00'), schedule_state: 'waiting', next_at: local(12, 1, 2), then_action: { kind: 'prompt', task_id: '1', terminal_id: 't1', text: 'Run the checks' } }),
  node(4, 'Renew the certificate', 'todo', 60, { schedule: { kind: 'once', at: '2026-12-05T10:00', tz: 'Asia/Taipei' }, schedule_state: 'waiting', next_at: local(12, 5, 10) }),
  node(5, 'Old engine task', 'todo', 50, { schedule: repeat('daily', '05:00'), schedule_state: 'waiting', next_at: local(12, 1, 5) }),
  node(6, 'Offline owner task', 'todo', 40, { schedule: repeat('daily', '06:00'), schedule_state: 'waiting', next_at: local(12, 1, 6) }),
  BACKGROUND_ITEM(),
  node(7, 'Failed backup', 'waiting_user', 30, {
    attention_reason: 'Script failed (exit 2) at 03:00', schedule: repeat('daily', '03:00'), schedule_state: 'due', next_at: local(12, 1, 3), last_exit: 2, then_action: SCRIPT,
  }),
];
const BACKGROUND_ITEM = () => node(8, 'Poll the queue', 'todo', 20, {
  schedule: { kind: 'repeat', rule: { freq: 'minutes', interval: 10, starts: '2026-11-30T09:00' }, tz: 'Asia/Taipei' }, schedule_state: 'waiting', next_at: local(11, 30, 10, 10), last_fired_at: local(11, 30, 10, 0), runs: 40, then_action: SCRIPT,
});
const REMOTE_ITEMS = () => [node(1, 'Deploy check', 'todo', 10, { schedule: repeat('daily', '04:00'), schedule_state: 'waiting', next_at: local(12, 1, 4) })];

const run = (id, minutesAgo, extra = {}) => {
  const started = new Date(NOW.getTime() - minutesAgo * 60000);
  return { id, kind: 'script', trigger: 'schedule', started_at: started.toISOString(), finished_at: new Date(started.getTime() + 12000).toISOString(), outcome: 'ok', exit_code: 0, duration_ms: 12000, summary: 'Backed up 12 files', terminal_id: 't9', has_log: true, log_truncated: false, ...extra };
};
// Item 2 (a script): 25 records, the newest first; the six newest show every outcome.
const SCRIPT_RUNS = () => {
  const list = [
    run(125, 1, { outcome: 'running', finished_at: null, exit_code: null, duration_ms: null, summary: 'Running in Fix login', has_log: false, trigger: 'manual' }),
    run(124, 60, { summary: 'Backed up 12 files' }),
    run(123, 120, { outcome: 'failed', exit_code: 2, duration_ms: 184000, summary: 'rsync: connection unexpectedly closed (code 12) and a very long tail that has to be cut with an ellipsis on a phone screen', log_truncated: true }),
    run(122, 180, { outcome: 'stopped', exit_code: null, duration_ms: 1800000, summary: 'Stopped after 30 min' }),
    run(121, 240, { outcome: 'skipped', exit_code: null, duration_ms: null, summary: 'The last run still runs', has_log: false }),
  ];
  for (let id = 120; id > 100; id -= 1) list.push(run(id, (126 - id) * 60));
  return list;
};
// Item 8 (a script in the background): a running record with a run id and no terminal, an ok one, a failed one whose log was removed, a stopped one.
const BACKGROUND_RUNS = () => [
  run(303, 0, { outcome: 'running', finished_at: null, exit_code: null, duration_ms: null, summary: 'Script running', has_log: false, terminal_id: null, run_id: 'run_live' }),
  run(302, 10, { terminal_id: null, run_id: 'run_a', summary: 'Script exited 0' }),
  run(301, 20, { outcome: 'failed', exit_code: 3, terminal_id: null, run_id: 'run_b', has_log: false, log_removed: true, summary: 'Script exited 3' }),
  run(300, 30, { outcome: 'stopped', exit_code: null, terminal_id: null, run_id: 'run_c', summary: 'Script stopped after 30 min \u00b7 it had no terminal; a script that waits for typed input ends at its time limit' }),
];
const PROMPT_RUNS = () => [
  run(31, 30, { kind: 'prompt', outcome: 'busy', exit_code: null, duration_ms: null, summary: 'The session was busy; the prompt was not sent', has_log: false, terminal_id: 't1' }),
  run(30, 90, { kind: 'prompt', outcome: 'ok', exit_code: null, duration_ms: 400, summary: 'Prompt sent to Claude 1', has_log: false, terminal_id: 't1' }),
];
const LONG_LINE = `${'x'.repeat(600)}END`;
const LOGS = {
  302: { log: 'queue empty\n', truncated: false, bytes: 12 },
  300: { log: 'waiting for input\n', truncated: false, bytes: 18 },
  124: { log: 'rsync -a notes/ backup/\nsent 12 files\ndone\n', truncated: false, bytes: 40 },
  123: { log: `${Array.from({ length: 80 }, (unused, index) => `line ${index + 1}`).join('\n')}\n${LONG_LINE}\n[... output cut ...]\nrsync error: code 12\n`, truncated: true, bytes: 900000 },
};

function makeWorld({ remoteRuns = true } = {}) {
  return {
    calls: [], errors: [], remoteRuns,
    runs: { '/api/attention': { 2: SCRIPT_RUNS(), 3: PROMPT_RUNS(), 4: [], 7: [], 8: BACKGROUND_RUNS() }, '/api/remote-servers/7/attention': { 1: [run(9, 10, { kind: 'remind', outcome: 'ok', exit_code: null, duration_ms: null, summary: 'Reminded', has_log: false })] } },
    dbs: { '/api/attention': { items: LOCAL_ITEMS(), host: 'mac', instance: 'inst-local' }, '/api/remote-servers/7/attention': { items: REMOTE_ITEMS(), host: 'k01', instance: 'inst-k01' } },
  };
}

async function attention(world, base, rest, method, body, json, search) {
  const db = world.dbs[base];
  if (rest === '' && method === 'GET') return json({ items: db.items, host: db.host, instance_id: db.instance });
  if (rest === '/schedule/preview' && method === 'POST') return json({ next: [local(12, 1, 3)], text: 'Every day at 03:00' });
  const runs = rest.match(/^\/(\d+)\/runs$/);
  if (runs && method === 'GET') {
    const id = Number(runs[1]);
    if (id === 5) return json({ error: 'ATTENTION_RUNS_UNSUPPORTED', message: 'This engine does not keep run records' }, 501);
    if (id === 6) return json({ error: 'ATTENTION_OWNER_OFFLINE', message: 'The device is offline' }, 409);
    const params = new URLSearchParams(search);
    const limit = Number(params.get('limit')) || 20;
    const failedOnly = params.get('outcome') === 'failed';
    const all = (world.runs[base][id] || []).filter(entry => !failedOnly || entry.outcome === 'failed' || entry.outcome === 'stopped');
    const before = params.get('before');
    const start = before ? all.findIndex(entry => String(entry.id) === before) + 1 : 0;
    const page = all.slice(start, start + limit);
    return json({ runs: page, has_more: start + limit < all.length });
  }
  const log = rest.match(/^\/(\d+)\/runs\/(\d+)\/log$/);
  if (log && method === 'GET' && log[2] === '303') return world.live ? json({ ...world.live, running: true }) : json({ error: 'LOG_NOT_FOUND', message: 'This run has no log' }, 404);
  if (log && method === 'GET') return LOGS[log[2]] ? json(LOGS[log[2]]) : json({ error: 'LOG_NOT_FOUND', message: 'The log is gone' }, 404);
  const runNow = rest.match(/^\/(\d+)\/run-now$/);
  if (runNow && method === 'POST') {
    const id = Number(runNow[1]);
    const item = db.items.find(entry => entry.id === id);
    const record = run(200, 0, { outcome: 'running', finished_at: null, exit_code: null, duration_ms: null, summary: 'Started again', has_log: false, trigger: 'manual' });
    world.runs[base][id] = [record, ...(world.runs[base][id] || [])];
    return json({ item: { ...item }, run: record });
  }
  const one = rest.match(/^\/(\d+)$/);
  if (one && method === 'GET') return json({ item: db.items.find(entry => entry.id === Number(one[1])), events: [] });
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
  if (p === '/api/remote-servers') return json([{ id: 7, name: 'K01', status: 'online', enabled: true, instance_id: 'inst-k01' }]);
  if (p === '/api/task-list/hidden-devices') return json({ hidden: [] });
  if (p === '/api/tasks' && method === 'GET') return json([{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login', archived_at: null }]);
  if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
  if (p === '/api/tasks/1/terminals') return json([{ terminal_id: 't1', title: 'Claude 1' }]);
  const body = request.postData() ? JSON.parse(request.postData()) : undefined;
  if (p.startsWith('/api/attention')) {
    world.calls.push({ method, path: p + url.search });
    return attention(world, '/api/attention', p.slice('/api/attention'.length), method, body, json, url.search);
  }
  const remote = p.match(/^\/api\/remote-servers\/7(\/.*)$/);
  if (remote) {
    const rest = remote[1];
    if (rest.startsWith('/attention')) {
      world.calls.push({ method, path: p + url.search, remote: 7 });
      return attention(world, '/api/remote-servers/7/attention', rest.slice('/attention'.length), method, body, json, url.search);
    }
    if (rest === '/info') return json({ capabilities: ['attention:remote', 'attention:schedule', ...(world.remoteRuns ? ['attention:runs'] : [])] });
    if (rest === '/tasks' && method === 'GET') return json([]);
    if (rest === '/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (/terminal-activity$|terminal-subagents$/.test(rest)) return json({});
    return json({ error: 'not mocked' }, 404);
  }
  if (/terminal-activity$|terminal-subagents$/.test(p)) return json({});
  return json({ error: 'not mocked' }, 404);
}

async function openPage(browser, world, { viewport, touch = true }) {
  const scale = SHOTS ? { deviceScaleFactor: touch ? 3 : 1 } : {};
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...scale });
  const page = await context.newPage();
  await page.clock.setFixedTime(NOW);
  page.on('pageerror', error => world.errors.push(error.message));
  await page.addInitScript(() => {
    // Plain HTTP has no Clipboard API: copyText falls back to a selected text area and the copy command; what it copied is kept here.
    document.addEventListener('copy', () => { const el = document.querySelector('body > textarea[readonly]'); window.copied = el ? el.value : String(getSelection()); }, true);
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
  });
  await page.route(`${ORIGIN}/**`, route => serve(world, route));
  await page.addInitScript(() => { if (!localStorage.getItem('h5-attention-view')) localStorage.setItem('h5-attention-view', 'all'); }); // the List view, not the Desk
  await page.goto(`${ORIGIN}/h5`);
  const how = touch ? 'tap' : 'click';
  const terminal = page.locator('#h5-tasks .h5-terminal-list[data-task="local|1"] .h5-terminal-main').first();
  if (!(await terminal.isVisible())) await page.locator('.h5-task-item', { hasText: 'Fix login' })[how]();
  await terminal[how]();
  await page.waitForFunction(() => innerWidth >= 900 || !document.body.classList.contains('h5-tasks-open') && Math.abs(document.getElementById('h5-app').getBoundingClientRect().left) < 0.5);
  await page.waitForFunction(() => window.H5UI && window.openStreams('/api/attention/stream').length === 1);
  await page.waitForFunction(() => window.openStreams('/api/remote-servers/7/attention/stream').length === 1);
  return { context, page };
}

async function openSheet(page, how) {
  if (how === 'click' && await page.locator('#h5-more').isVisible()) await page.locator('#h5-more').click();
  await openAttention(page, how);
  await page.locator('#h5-more-menu .MuiBackdrop-root').waitFor({ state: 'hidden' });
  await page.locator(`${SHEET} .h5-attention-panel`).waitFor({ state: 'visible' });
  await page.waitForFunction(sheet => { const el = document.querySelector(`${sheet} .h5-attention-panel`); return el && ['none', 'matrix(1, 0, 0, 1, 0, 0)'].includes(getComputedStyle(el).transform); }, SHEET);
  await page.locator(`${SHEET} .h5-attention-row`).first().waitFor();
}
const row = (page, key) => page.locator(`#h5-attention-body .h5-attention-row[data-key="${key}"]`);
const notice = page => page.locator('.h5-notice .h5-notice-message');
const runsCalls = (world, test = () => true) => world.calls.filter(call => /\/runs\?/.test(call.path) && test(call));
async function editView(page, key, how) {
  await row(page, key).locator('.h5-attention-open')[how]();
  await page.locator(EDIT).waitFor();
}
async function closeEdit(page) {
  await quiet(page); // a notice may lie over the close button on a phone
  await page.locator('#h5-attention-edit-close').click();
  await page.locator(EDIT).waitFor({ state: 'detached' });
}
const quiet = async page => { await page.evaluate(() => window.H5UI.clearNotices()); await page.locator('.h5-notice').first().waitFor({ state: 'detached', timeout: 3000 }).catch(() => {}); };
const noOverflow = (page, scope) => page.evaluate(sel => { const panel = document.querySelector(sel); return [...panel.querySelectorAll('*')].filter(el => { const r = el.getBoundingClientRect(); return r.width && r.right > innerWidth + 0.5; }).map(el => el.className.toString().split(' ')[0] || el.tagName); }, scope);
const small = (page, scope) => page.evaluate(sel => [...document.querySelectorAll(`${sel} button`)]
  .filter(el => el.offsetParent !== null)
  .map(el => { const r = el.getBoundingClientRect(); return { id: el.id || el.className.split(' ')[0], w: r.width, h: r.height }; })
  .filter(r => r.w && (r.w < 44 || r.h < 44)), scope);
const pad = n => String(n).padStart(2, '0');
const mmdd = iso => { const d = new Date(iso); return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const rowsOf = page => page.locator('#h5-attention-runs .h5-attention-run');

// The script item: every outcome, the log, Show more, the refresh button and the live refresh.
async function checkScript(page, world, how) {
  await editView(page, 'local:2', how);
  await page.locator('#h5-attention-runs-list').waitFor();
  assert.equal(await page.locator('#h5-attention-runs-title').textContent(), 'Runs');
  // Below the schedule fields.
  assert.ok(await page.evaluate(() => document.getElementById('h5-attention-schedule').compareDocumentPosition(document.getElementById('h5-attention-runs')) & Node.DOCUMENT_POSITION_FOLLOWING));
  assert.equal(runsCalls(world).at(-1).path, '/api/attention/2/runs?limit=20');
  assert.equal(await rowsOf(page).count(), 20);
  const ids = await rowsOf(page).evaluateAll(els => els.map(el => el.dataset.id));
  assert.deepEqual(ids.slice(0, 5), ['125', '124', '123', '122', '121'], 'newest first');
  assert.deepEqual(await rowsOf(page).evaluateAll(els => els.slice(0, 5).map(el => el.dataset.outcome)), ['running', 'ok', 'failed', 'stopped', 'skipped']);
  const first = rowsOf(page).nth(0);
  assert.equal(await first.locator('.h5-attention-run-spinner').count(), 1, 'a running record has a spinner');
  assert.equal(await first.locator('.h5-attention-run-dot').count(), 0);
  assert.equal(await first.locator('.h5-attention-run-outcome').textContent(), 'Running');
  assert.equal(await first.locator('.h5-attention-run-duration').count(), 0);
  assert.equal(await first.locator('.h5-attention-run-manual').textContent(), 'Run now');
  assert.equal(await first.locator('.h5-attention-run-log').count(), 0, 'no log yet');
  const ok = rowsOf(page).nth(1);
  assert.equal(await ok.locator('.h5-attention-run-time').textContent(), mmdd(SCRIPT_RUNS()[1].started_at));
  assert.equal(await ok.locator('.h5-attention-run-kind').textContent(), 'Script');
  assert.equal(await ok.locator('.h5-attention-run-outcome').textContent(), 'Exit 0');
  assert.equal(await ok.locator('.h5-attention-run-duration').textContent(), '12 s');
  assert.equal(await ok.locator('.h5-attention-run-summary').textContent(), 'Backed up 12 files');
  const colours = await rowsOf(page).evaluateAll(els => els.slice(1, 5).map(el => getComputedStyle(el.querySelector('.h5-attention-run-dot')).backgroundColor));
  assert.equal(new Set(colours).size, 4, `four different dot colours: ${colours}`);
  const [green, red, , amber] = colours.map(text => text.match(/\d+/g).map(Number));
  assert.ok(green[1] > green[0] && green[1] > green[2], `ok is green: ${green}`);
  assert.ok(red[0] > red[1] && red[0] > red[2], `failed is red: ${red}`);
  assert.ok(amber[0] > amber[2] && amber[1] > amber[2], `skipped is amber: ${amber}`);
  const failed = rowsOf(page).nth(2);
  assert.equal(await failed.locator('.h5-attention-run-outcome').textContent(), 'Exit 2');
  assert.equal(await failed.locator('.h5-attention-run-duration').textContent(), '3 min 4 s');
  assert.equal(await failed.locator('.h5-attention-run-summary').evaluate(el => getComputedStyle(el).whiteSpace), 'nowrap', 'one line');
  assert.equal(await rowsOf(page).nth(3).locator('.h5-attention-run-outcome').textContent(), 'Stopped');
  assert.equal(await rowsOf(page).nth(3).locator('.h5-attention-run-duration').textContent(), '30 min');
  assert.equal(await rowsOf(page).nth(4).locator('.h5-attention-run-outcome').textContent(), 'Skipped');

  // The log of the failed run: cut, monospace, scrolls within 240px, wraps the long line; Copy log and Download.
  const logButton = failed.locator('.h5-attention-run-log');
  assert.equal(await logButton.getAttribute('aria-expanded'), 'false');
  await logButton[how]();
  await failed.locator('.h5-attention-run-log-text').waitFor();
  assert.equal(await logButton.getAttribute('aria-expanded'), 'true');
  assert.equal(world.calls.filter(call => call.path === '/api/attention/2/runs/123/log').length, 1);
  assert.equal(await failed.locator('.h5-attention-run-truncated').textContent(), 'Output was cut: showing the start and the end.');
  const box = await failed.locator('.h5-attention-run-log-text').evaluate(el => ({ h: el.getBoundingClientRect().height, sh: el.scrollHeight, w: el.scrollWidth, cw: el.clientWidth, font: getComputedStyle(el).fontFamily, ws: getComputedStyle(el).whiteSpace }));
  assert.ok(box.h <= 240.5 && box.sh > box.h, `scrolls inside 240px: ${JSON.stringify(box)}`);
  assert.ok(box.w <= box.cw + 1, 'long lines wrap');
  assert.match(box.font, /monospace|Menlo/);
  assert.equal(box.ws, 'pre-wrap');
  if (SHOTS) { await failed.scrollIntoViewIfNeeded(); await quiet(page); await page.screenshot({ path: path.join(SHOTS, `runs-log-${how === 'tap' ? 390 : 1440}.png`) }); }
  await failed.locator('.h5-attention-run-copy')[how]();
  await notice(page).filter({ hasText: 'Log copied' }).waitFor();
  assert.equal(await page.evaluate(() => window.copied), LOGS[123].log);
  const [download] = await Promise.all([page.waitForEvent('download'), failed.locator('.h5-attention-run-download')[how]()]);
  assert.equal(download.suggestedFilename(), 'Nightly-backup-run-123.log');
  assert.equal(fs.readFileSync(await download.path(), 'utf8'), LOGS[123].log);
  // Closed and opened again: no second read.
  await logButton[how]();
  assert.equal(await failed.locator('.h5-attention-run-log-text').count(), 0);
  // A log that is gone.
  const gone = rowsOf(page).nth(3);
  await gone.locator('.h5-attention-run-log')[how]();
  await gone.locator('.h5-attention-run-log-error', { hasText: 'The log of this run is no longer kept.' }).waitFor();

  // Show more: the page before the oldest shown record.
  await page.locator('#h5-attention-runs-more')[how]();
  await page.waitForFunction(() => document.querySelectorAll('#h5-attention-runs .h5-attention-run').length === 25);
  assert.equal(runsCalls(world).at(-1).path, '/api/attention/2/runs?limit=20&before=106');
  assert.equal(await page.locator('#h5-attention-runs-more').count(), 0, 'nothing more');

  // The refresh button reads the newest page again and keeps the older ones.
  const before = runsCalls(world).length;
  world.runs['/api/attention'][2][0] = { ...world.runs['/api/attention'][2][0], outcome: 'ok', exit_code: 0, duration_ms: 5000, finished_at: NOW.toISOString(), has_log: true };
  await page.locator('#h5-attention-runs-refresh')[how]();
  await page.waitForFunction(() => document.querySelector('#h5-attention-runs .h5-attention-run[data-id="125"]').dataset.outcome === 'ok');
  assert.equal(runsCalls(world).length, before + 1);
  assert.equal(await rowsOf(page).count(), 25);
  assert.equal(await rowsOf(page).nth(0).locator('.h5-attention-run-duration').textContent(), '5 s');

  // Live: the item's last_fired_at changes on the stream; a new run is read and shows on top.
  world.runs['/api/attention'][2].unshift(run(126, 0, { outcome: 'running', finished_at: null, exit_code: null, duration_ms: null, summary: 'Running', has_log: false }));
  const item = { ...world.dbs['/api/attention'].items.find(entry => entry.id === 2), last_fired_at: NOW.toISOString(), schedule_state: 'due', status: 'working', updated_at: new Date(NOW.getTime() + 1000).toISOString() };
  await page.evaluate(entry => window.emitOn('/api/attention/stream', { kind: 'updated', item: entry, event: null }), item);
  await page.waitForFunction(() => document.querySelector('#h5-attention-runs .h5-attention-run')?.dataset.id === '126');
  assert.equal(await rowsOf(page).count(), 26);

  if (how === 'tap') {
    assert.deepEqual(await small(page, '#h5-attention-runs'), [], 'touch targets are at least 44px');
    assert.deepEqual(await noOverflow(page, EDIT), [], 'nothing wider than the screen');
  }
  if (SHOTS) { await page.locator('#h5-attention-runs').scrollIntoViewIfNeeded(); await quiet(page); await page.screenshot({ path: path.join(SHOTS, `runs-list-${how === 'tap' ? 390 : 1440}.png`) }); }
  await closeEdit(page);
}

// A script in the background (every 10 minutes): the schedule fields, the live log, "Log removed" and "Failed only".
async function checkBackground(page, world, how) {
  await editView(page, 'local:8', how);
  await page.locator('#h5-attention-runs-list').waitFor();
  assert.equal(await page.locator('#h5-attention-repeat-freq').inputValue(), 'minutes');
  assert.equal(await page.locator('#h5-attention-repeat-freq option:checked').textContent(), 'Every N minutes');
  assert.equal(await page.locator('#h5-attention-repeat-sub-interval').inputValue(), '10');
  assert.equal(await page.locator('#h5-attention-repeat-time').count(), 0, 'no clock time');
  assert.equal(await page.locator('#h5-attention-repeat-starts').count(), 0, 'no start date');
  assert.equal(await page.locator('#h5-attention-duration-row').count(), 0, 'no length');
  assert.deepEqual(await rowsOf(page).evaluateAll(els => els.map(el => el.dataset.id)), ['303', '302', '301', '300']);
  // The running record has no terminal; its log so far is read, and again later.
  const live = rowsOf(page).nth(0);
  assert.equal(await live.locator('.h5-attention-run-spinner').count(), 1);
  await live.locator('.h5-attention-run-log')[how]();
  await live.locator('.h5-attention-run-log-text').waitFor();
  assert.equal(await live.locator('.h5-attention-run-log-text').textContent(), ' ', 'nothing written yet');
  assert.equal(await live.locator('.h5-attention-run-following').textContent(), 'The script is still running. The log updates by itself.');
  world.live = { log: 'step 1\n', truncated: false, bytes: 7 };
  await live.locator('.h5-attention-run-log-text', { hasText: 'step 1' }).waitFor({ timeout: 8000 });
  await live.locator('.h5-attention-run-log')[how]();
  // A record whose log was removed says so and has no Log button.
  const removed = rowsOf(page).nth(2);
  assert.equal(await removed.locator('.h5-attention-run-log-removed').textContent(), 'Log removed');
  assert.equal(await removed.locator('.h5-attention-run-log').count(), 0);
  assert.equal(await rowsOf(page).nth(1).locator('.h5-attention-run-log-removed').count(), 0);
  // The stopped run explains that it had no terminal.
  assert.match(await rowsOf(page).nth(3).locator('.h5-attention-run-summary').textContent(), /it had no terminal; a script that waits for typed input ends at its time limit$/);
  // Failed only: the failed and the stopped runs, asked of the engine; off again: all of them.
  const chip = page.locator('#h5-attention-runs-failed');
  assert.equal(await chip.getAttribute('aria-pressed'), 'false');
  await chip[how]();
  await page.waitForFunction(() => document.querySelectorAll('#h5-attention-runs .h5-attention-run').length === 2);
  assert.deepEqual(await rowsOf(page).evaluateAll(els => els.map(el => el.dataset.id)), ['301', '300']);
  assert.equal(await chip.getAttribute('aria-pressed'), 'true');
  assert.equal(runsCalls(world).at(-1).path, '/api/attention/8/runs?limit=20&outcome=failed');
  await chip[how]();
  await page.waitForFunction(() => document.querySelectorAll('#h5-attention-runs .h5-attention-run').length === 4);
  assert.equal(runsCalls(world).at(-1).path, '/api/attention/8/runs?limit=20');
  if (how === 'tap') assert.deepEqual(await small(page, '#h5-attention-runs'), [], 'touch targets are at least 44px');
  await closeEdit(page);
  world.live = null;
}

async function checkStates(page, world, how, { remoteRuns }) {
  // A plain task: no section and no request.
  const calls = runsCalls(world).length;
  await editView(page, 'local:1', how);
  assert.equal(await page.locator('#h5-attention-runs').count(), 0);
  await closeEdit(page);
  // A prompt: busy and sent, no log button.
  await editView(page, 'local:3', how);
  await page.locator('#h5-attention-runs-list').waitFor();
  assert.deepEqual(await rowsOf(page).locator('.h5-attention-run-outcome').allTextContents(), ['Session busy', 'Sent']);
  assert.deepEqual(await rowsOf(page).locator('.h5-attention-run-kind').allTextContents(), ['Prompt', 'Prompt']);
  assert.equal(await rowsOf(page).nth(1).locator('.h5-attention-run-duration').textContent(), '<1 s');
  assert.equal(await page.locator('#h5-attention-runs .h5-attention-run-log').count(), 0);
  const amber = await rowsOf(page).nth(0).locator('.h5-attention-run-dot').evaluate(el => getComputedStyle(el).backgroundColor.match(/\d+/g).map(Number));
  assert.ok(amber[0] > amber[2], `busy is amber: ${amber}`);
  await closeEdit(page);
  // Empty.
  await editView(page, 'local:4', how);
  await page.locator('#h5-attention-runs-empty').waitFor();
  assert.equal(await page.locator('#h5-attention-runs-empty').textContent(), 'No runs yet. The first one appears when the task runs.');
  assert.equal(await page.locator('#h5-attention-runs-more').count(), 0);
  if (SHOTS) { await page.locator('#h5-attention-runs').scrollIntoViewIfNeeded(); await quiet(page); await page.screenshot({ path: path.join(SHOTS, `runs-empty-${how === 'tap' ? 390 : 1440}.png`) }); }
  await closeEdit(page);
  // 501: no section.
  await editView(page, 'local:5', how);
  await page.waitForFunction(() => !document.getElementById('h5-attention-runs'));
  assert.ok(runsCalls(world, call => call.path.startsWith('/api/attention/5/runs')).length >= 1);
  await closeEdit(page);
  // The owner offline.
  await editView(page, 'local:6', how);
  await page.locator('#h5-attention-runs-offline').waitFor();
  assert.equal(await page.locator('#h5-attention-runs-offline').textContent(), 'The device this task belongs to is offline. Runs show when it is back.');
  await closeEdit(page);
  // A linked engine: through the proxy when it lists attention:runs; no section and no request when it does not.
  await editView(page, 'remote:7:1', how);
  if (remoteRuns) {
    await page.locator('#h5-attention-runs-list').waitFor();
    assert.equal(runsCalls(world, call => call.remote === 7).at(-1).path, '/api/remote-servers/7/attention/1/runs?limit=20');
    assert.equal(await rowsOf(page).locator('.h5-attention-run-kind').textContent(), 'Reminder');
    assert.equal(await rowsOf(page).locator('.h5-attention-run-outcome').textContent(), 'Reminded');
  } else {
    await page.locator('#h5-attention-schedule').waitFor();
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#h5-attention-runs').count(), 0, 'an engine without attention:runs has no section');
    assert.equal(runsCalls(world, call => call.remote === 7).length, 0, 'and is not asked');
  }
  await closeEdit(page);
  assert.ok(runsCalls(world).length > calls);
}

// Run again of the panel (a failed script) while its edit view is not open, then open: the record is there; and with the view open the list is read again.
async function checkRunNow(page, world, how) {
  await row(page, 'local:7').locator('.h5-attention-action[data-action="run-again"]')[how]();
  await notice(page).filter({ hasText: 'The script runs again' }).waitFor();
  await editView(page, 'local:7', how);
  await page.locator('#h5-attention-runs-list').waitFor();
  assert.equal(await rowsOf(page).first().getAttribute('data-id'), '200');
  assert.equal(await rowsOf(page).first().locator('.h5-attention-run-manual').textContent(), 'Run now');
  // With the view open: the panel's run-now event reads the list again.
  const before = runsCalls(world, call => call.path.startsWith('/api/attention/7/runs')).length;
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('h5-attention-run-now', { detail: { key: 'local:7', run: null } })));
  for (let wait = 0; wait < 40 && runsCalls(world, call => call.path.startsWith('/api/attention/7/runs')).length === before; wait += 1) await page.waitForTimeout(50);
  assert.equal(runsCalls(world, call => call.path.startsWith('/api/attention/7/runs')).length, before + 1);
  await closeEdit(page);
}

async function testPhone(browser) {
  const world = makeWorld();
  const { context, page } = await openPage(browser, world, { viewport: { width: 390, height: 844 } });
  await openSheet(page, 'tap');
  await checkScript(page, world, 'tap');
  await checkBackground(page, world, 'tap');
  await checkStates(page, world, 'tap', { remoteRuns: true });
  await checkRunNow(page, world, 'tap');
  assert.deepEqual(world.errors, []);
  await context.close();
}

async function testComputer(browser) {
  const world = makeWorld({ remoteRuns: false });
  const { context, page } = await openPage(browser, world, { viewport: { width: 1440, height: 900 }, touch: false });
  await openSheet(page, 'click');
  await checkScript(page, world, 'click');
  await checkBackground(page, world, 'click');
  await checkStates(page, world, 'click', { remoteRuns: false });
  assert.deepEqual(world.errors, []);
  await context.close();
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  try {
    for (const [name, test] of [['phone 390 touch', testPhone], ['computer 1440 mouse', testComputer]]) {
      await test(browser);
      console.log(`  ${name}: ok`);
    }
    console.log('h5 attention runs browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
