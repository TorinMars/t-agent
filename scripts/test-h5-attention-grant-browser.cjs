// The Permissions part of the T-Attention edit view (scripts/h5-shell/AttentionGrant.jsx, attention-grants.mjs; "Schedule grants" in
// docs/design/attention-schedules.md), in real Chromium with the grant routes mocked by Playwright routes and a fixed clock:
// - a script: four checkboxes "Allow the script to use" (all on by default, what the saved action lists otherwise), the state line ("Last used today 10:42 ·
//   browser", "Not used yet", "Revoked on 11-30 09:00: Revoked by you"), Revoke with the confirm dialog (error colour; Cancel changes nothing), "Issue a new one";
//   an unchecked box is saved as `then_action.grant_scopes`, and a script with all four sends none (an older engine does not know the field);
// - a prompt: "Uses the permissions of its session" and no checkbox; a reminder: no part;
// - an engine that is too old ("K01 needs an update to give this script its own permissions"), an owner that is offline, a refusal of the last run;
// - a linked engine through the remote proxy; phone 390x844 touch (44px targets, nothing wider than the screen) and computer 1440x900 mouse.
// CHROME_PATH=<chrome> picks the browser; H5_SHOT_DIR=<dir> saves screenshots (grant-*.png).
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
const ALL = ['browser', 'oss', 'notify', 'mindmap'];
// The history of "Revoked backup": the grant ended with one of the fixed English reasons (the page translates it).
const REVOKED_EVENT = { id: 901, item_id: 3, at: local(11, 29, 9, 0), type: 'grant_revoked', actor: '', data: { reason: 'The script changed' } };

const NONE = { schedule: null, then_action: null, next_at: null, schedule_state: null, runs: 0, last_fired_at: null, last_done_at: null };
const node = (id, title, status, order, extra = {}) => ({
  id, title, status, parent_id: null, sort_order: order, custom_status: null, result: null, priority: 'none', source: 'user', updated_at: AT, created_at: AT, ...NONE, ...extra,
});
const repeat = (freq, time) => ({ kind: 'repeat', rule: { freq, time }, tz: 'Asia/Taipei' });
const script = (extra = {}) => ({ kind: 'script', task_id: '1', script: './backup.sh', timeout_min: 30, ...extra });
const waiting = (id, title, order, then) => node(id, title, 'todo', order, { schedule: repeat('daily', '03:00'), schedule_state: 'waiting', next_at: local(12, 1, 3), then_action: then });
const LOCAL_ITEMS = () => [
  node(1, 'Release 2.0', 'todo', 90),
  waiting(2, 'Nightly backup', 80, script()),
  waiting(3, 'Revoked backup', 70, script()),
  waiting(4, 'Nightly check', 60, { kind: 'prompt', task_id: '1', terminal_id: 't1', text: 'Run the checks' }),
  waiting(5, 'Old engine script', 50, script()),
  waiting(6, 'Offline owner script', 40, script()),
  waiting(7, 'Only some', 30, script({ grant_scopes: ['browser', 'notify'] })),
  waiting(8, 'Refused script', 20, script()),
  node(9, 'Just a reminder', 'todo', 10, { schedule: repeat('daily', '04:00'), schedule_state: 'waiting', next_at: local(12, 1, 4) }),
];
const REMOTE_ITEMS = () => [waiting(1, 'Deploy script', 10, script())];

const grantOf = (extra = {}) => ({
  id: 'g_0123456789abcdef', item_title: 'Nightly backup', task_id: 1, scopes: ALL, created_at: AT, last_used_at: null, last_used_scope: null, last_refusal: null, revoked_at: null, revoked_reason: null, ...extra,
});
const infoOf = (id, state, extra = {}) => ({ item_id: id, action: 'script', state, engine: { instance: 'inst-local', name: null, local: true }, scopes: ALL, grant: state === 'none' || state === 'unsupported' || state === 'offline' ? null : grantOf(), ...extra });

function makeWorld() {
  const used = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate(), 10, 42).toISOString();
  return {
    calls: [], errors: [], patches: [],
    grants: {
      '/api/attention': {
        2: infoOf(2, 'active', { grant: grantOf({ last_used_at: used, last_used_scope: 'browser' }) }),
        3: infoOf(3, 'revoked', { grant: grantOf({ revoked_at: local(11, 29, 9, 0), revoked_reason: 'The script changed' }) }),
        4: { item_id: 4, action: 'prompt', state: 'none', uses_session: true },
        7: infoOf(7, 'active', { scopes: ['browser', 'notify'], grant: grantOf({ scopes: ['browser', 'notify'] }) }),
        8: infoOf(8, 'active', { grant: grantOf({ last_used_at: used, last_used_scope: 'oss', last_refusal: { at: used, code: 'TCLI_GRANT_SCOPE', scope: 'mindmap', message: 'The scheduled task is not allowed to use mindmap' } }) }),
      },
      '/api/remote-servers/7/attention': { 1: infoOf(1, 'active', { engine: { instance: 'inst-k01', name: 'K01', local: false } }) },
    },
    dbs: { '/api/attention': { items: LOCAL_ITEMS(), host: 'mac', instance: 'inst-local' }, '/api/remote-servers/7/attention': { items: REMOTE_ITEMS(), host: 'k01', instance: 'inst-k01' } },
  };
}

async function attention(world, base, rest, method, body, json) {
  const db = world.dbs[base];
  if (rest === '' && method === 'GET') return json({ items: db.items, host: db.host, instance_id: db.instance });
  if (rest === '/schedule/preview' && method === 'POST') return json({ next: [local(12, 1, 3)], text: 'Every day at 03:00' });
  const grant = rest.match(/^\/(\d+)\/grant(?:\/(revoke|reissue))?$/);
  if (grant) {
    const id = Number(grant[1]);
    if (id === 5) return method === 'GET' ? json({ ...infoOf(5, 'unsupported', { engine: { instance: 'inst-k01', name: 'K01', local: false } }) }) : json({ error: 'GRANT_ENGINE_OLD', message: 'K01 needs an update to give this script its own permissions' }, 409);
    if (id === 6) return json({ error: 'ATTENTION_OWNER_OFFLINE', message: 'The device is offline' }, 409);
    const known = world.grants[base][id];
    if (!known) return json({ error: 'NOT_FOUND', message: 'Task not found' }, 404);
    if (method === 'POST' && grant[2] === 'revoke') world.grants[base][id] = { ...known, state: 'revoked', grant: grantOf({ revoked_at: local(11, 30, 10, 0), revoked_reason: 'Revoked by you' }) };
    if (method === 'POST' && grant[2] === 'reissue') world.grants[base][id] = { ...known, state: 'active', grant: grantOf({ id: 'g_fedcba9876543210' }) };
    return json(world.grants[base][id]);
  }
  const one = rest.match(/^\/(\d+)$/);
  if (one && method === 'GET') return json({ item: db.items.find(entry => entry.id === Number(one[1])), events: one[1] === '3' ? [REVOKED_EVENT] : [] });
  if (one && method === 'PATCH') {
    world.patches.push({ id: Number(one[1]), body });
    const item = db.items.find(entry => entry.id === Number(one[1]));
    return json({ item: { ...item, ...body }, events: [] });
  }
  if (/^\/\d+\/runs/.test(rest)) return json({ runs: [], has_more: false });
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
    return attention(world, '/api/attention', p.slice('/api/attention'.length), method, body, json);
  }
  const remote = p.match(/^\/api\/remote-servers\/7(\/.*)$/);
  if (remote) {
    const rest = remote[1];
    if (rest.startsWith('/attention')) {
      world.calls.push({ method, path: p + url.search, remote: 7 });
      return attention(world, '/api/remote-servers/7/attention', rest.slice('/attention'.length), method, body, json);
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

async function openPage(browser, world, { viewport, touch = true, language = null }) {
  const scale = SHOTS ? { deviceScaleFactor: touch ? 3 : 1 } : {};
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...scale });
  const page = await context.newPage();
  await page.clock.setFixedTime(NOW);
  page.on('pageerror', error => world.errors.push(error.message));
  await page.addInitScript(lang => {
    if (lang) localStorage.setItem('ta-lang', lang);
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
  }, language);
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

const grantCalls = (world, test = () => true) => world.calls.filter(call => /\/grant/.test(call.path) && test(call));
const part = page => page.locator('#h5-attention-grant');
const boxes = page => page.locator('#h5-attention-grant-scopes input[type="checkbox"]');
const stateLine = page => page.locator('#h5-attention-grant-state');

async function checkScript(page, world, how) {
  await editView(page, 'local:2', how);
  await part(page).waitFor();
  assert.equal(await page.locator('#h5-attention-grant-title').textContent(), 'Permissions');
  assert.equal(await page.locator('#h5-attention-grant-legend').textContent(), 'Allow the script to use');
  // Below the schedule fields, above the notes.
  assert.ok(await page.evaluate(() => document.getElementById('h5-attention-schedule').compareDocumentPosition(document.getElementById('h5-attention-grant')) & Node.DOCUMENT_POSITION_FOLLOWING));
  assert.deepEqual(await boxes(page).evaluateAll(els => els.map(el => [el.id, el.checked])), ALL.map(scope => [`h5-attention-grant-scope-${scope}`, true]));
  assert.deepEqual(await page.locator('#h5-attention-grant-scopes label').allTextContents(), ['Browser (tcli browser and tcli site)', 'Files (tcli oss)', 'Messages (tcli notify)', 'Mind maps (tcli mindmap)']);
  await stateLine(page).waitFor();
  assert.equal(await stateLine(page).textContent(), 'Last used today 10:42 · browser');
  assert.equal(grantCalls(world).at(-1).path, '/api/attention/2/grant');
  const revoke = page.locator('#h5-attention-grant-revoke');
  assert.equal(await revoke.textContent(), 'Revoke');
  const red = await revoke.evaluate(el => getComputedStyle(el).color.match(/\d+/g).map(Number));
  assert.ok(red[0] > red[1] && red[0] > red[2], `Revoke is in the error colour: ${red}`);
  if (SHOTS) await part(page).screenshot({ path: path.join(SHOTS, `grant-script-${how}.png`) });

  // Cancel changes nothing; the confirm dialog says what happens and its button is the error colour.
  await revoke[how]();
  await page.locator('#h5-confirm').waitFor();
  assert.equal(await page.locator('#h5-confirm-title').textContent(), 'Revoke the permissions of this script?');
  assert.match(await page.locator('#h5-confirm-body').textContent(), /Its next run fails at the first tcli call/);
  const accept = await page.locator('#h5-confirm-accept').evaluate(el => [el.textContent, getComputedStyle(el).color]);
  assert.equal(accept[0], 'Revoke');
  const accepted = accept[1].match(/\d+/g).map(Number);
  assert.ok(accepted[0] > accepted[1] && accepted[0] > accepted[2], `the confirm button is the error colour: ${accepted}`);
  await page.locator('#h5-confirm-cancel')[how]();
  await page.locator('#h5-confirm').waitFor({ state: 'detached' });
  assert.equal(grantCalls(world, call => call.method === 'POST').length, 0, 'cancel sends nothing');
  // Revoke: the state line says when and why, and the button turns into "Issue a new one".
  await revoke[how]();
  await page.locator('#h5-confirm-accept')[how]();
  await page.locator('#h5-attention-grant-reissue').waitFor();
  assert.deepEqual(grantCalls(world, call => call.method === 'POST').map(call => call.path), ['/api/attention/2/grant/revoke']);
  assert.equal(await stateLine(page).textContent(), 'Revoked on 11-30 10:00: Revoked by you');
  assert.equal(await page.locator('#h5-attention-grant-revoke').count(), 0);
  await quiet(page);
  await page.locator('#h5-attention-grant-reissue')[how]();
  await page.locator('#h5-attention-grant-revoke').waitFor();
  assert.deepEqual(grantCalls(world, call => call.method === 'POST').map(call => call.path), ['/api/attention/2/grant/revoke', '/api/attention/2/grant/reissue']);
  assert.equal(await stateLine(page).textContent(), 'Not used yet');

  // An unchecked scope is saved with the task; nothing is sent while all four stay on.
  assert.equal(await page.locator('#h5-attention-edit-save').isEnabled(), true);
  await page.locator('#h5-attention-grant-scope-oss').uncheck();
  await page.locator('#h5-attention-edit-save').click();
  await page.locator(EDIT).waitFor({ state: 'detached' });
  assert.deepEqual(world.patches.at(-1), { id: 2, body: { then_action: { kind: 'script', task_id: 1, script: './backup.sh', timeout_min: 30, grant_scopes: ['browser', 'notify', 'mindmap'] } } });
}

async function checkStates(page, world, how) {
  // The saved list is shown as it is, and saving it again without a change sends nothing.
  await editView(page, 'local:7', how);
  await part(page).waitFor();
  assert.deepEqual(await boxes(page).evaluateAll(els => els.map(el => el.checked)), [true, false, true, false]);
  const patches = world.patches.length;
  await page.locator('#h5-attention-grant-scope-mindmap').check();
  await page.locator('#h5-attention-grant-scope-oss').check();
  await page.locator('#h5-attention-edit-save').click();
  await page.locator(EDIT).waitFor({ state: 'detached' });
  assert.equal(world.patches.length, patches + 1);
  assert.equal('grant_scopes' in world.patches.at(-1).body.then_action, false, 'all four is the default and is not sent');
  // A revoked grant of a script: the reason in the state line.
  await editView(page, 'local:3', how);
  await page.locator('#h5-attention-grant-reissue').waitFor();
  assert.equal(await stateLine(page).textContent(), 'Revoked on 11-29 09:00: The script changed');
  await closeEdit(page);
  // The last refusal.
  await editView(page, 'local:8', how);
  await page.locator('#h5-attention-grant-refused').waitFor();
  assert.equal(await stateLine(page).textContent(), 'Last used today 10:42 · files');
  assert.equal(await page.locator('#h5-attention-grant-refused').textContent(), 'Last refused at 10:42: The scheduled task is not allowed to use mindmap');
  await closeEdit(page);
  // A prompt uses its session; a reminder has no part.
  await editView(page, 'local:4', how);
  await page.locator('#h5-attention-grant-session').waitFor();
  assert.equal(await page.locator('#h5-attention-grant-session').textContent(), 'Uses the permissions of its session');
  assert.equal(await boxes(page).count(), 0);
  assert.equal(grantCalls(world, call => call.path.startsWith('/api/attention/4/')).length, 0, 'a prompt is not asked');
  await closeEdit(page);
  await editView(page, 'local:9', how);
  await page.locator('#h5-attention-schedule').waitFor();
  assert.equal(await part(page).count(), 0);
  await closeEdit(page);
  // An engine that is too old, and an owner that is offline: a line, the boxes stay (the choice is saved with the task).
  await editView(page, 'local:5', how);
  await page.locator('#h5-attention-grant-old').waitFor();
  assert.equal(await page.locator('#h5-attention-grant-old').textContent(), 'K01 needs an update to give this script its own permissions');
  assert.equal(await boxes(page).count(), 4);
  assert.equal(await page.locator('#h5-attention-grant-revoke').count(), 0);
  await closeEdit(page);
  await editView(page, 'local:6', how);
  await page.locator('#h5-attention-grant-offline').waitFor();
  assert.equal(await page.locator('#h5-attention-grant-offline').textContent(), 'The device that runs this script cannot be reached. Its permissions show when it is back.');
  await closeEdit(page);
  // A linked engine: through the proxy.
  await editView(page, 'remote:7:1', how);
  await page.locator('#h5-attention-grant-revoke').waitFor();
  assert.equal(grantCalls(world, call => call.remote === 7).at(-1).path, '/api/remote-servers/7/attention/1/grant');
  await closeEdit(page);
}

async function checkLayout(page, how) {
  await editView(page, 'local:2', how);
  await part(page).waitFor();
  await page.locator('#h5-attention-grant-revoke').waitFor();
  assert.deepEqual(await noOverflow(page, '#h5-attention-grant'), []);
  if (how === 'tap') {
    assert.deepEqual(await small(page, '#h5-attention-grant'), [], 'the buttons are at least 44px');
    const targets = await boxes(page).evaluateAll(els => els.map(el => { const r = el.closest('label').getBoundingClientRect(); return [r.width, r.height]; }));
    for (const [w, h] of targets) assert.ok(w >= 44 && h >= 44, `a checkbox row is a 44px target: ${w}x${h}`);
  }
  await closeEdit(page);
}

async function testPhone(browser) {
  const world = makeWorld();
  const { context, page } = await openPage(browser, world, { viewport: { width: 390, height: 844 } });
  await openSheet(page, 'tap');
  await checkLayout(page, 'tap');
  await checkScript(page, world, 'tap');
  await checkStates(page, world, 'tap');
  assert.deepEqual(world.errors, []);
  await context.close();
}

// The revoke reason in the history is translated: the sentence and the reason, in English and in Chinese.
async function testHistoryLanguage(browser, language, expected) {
  const world = makeWorld();
  const { context, page } = await openPage(browser, world, { viewport: { width: 1440, height: 900 }, touch: false, language });
  await openSheet(page, 'click');
  await editView(page, 'local:3', 'click');
  await page.locator('#h5-attention-history .h5-attention-event').first().waitFor();
  assert.equal((await page.locator('#h5-attention-history .h5-attention-sentence').first().textContent()).trim(), expected);
  assert.deepEqual(world.errors, []);
  await context.close();
}

async function testComputer(browser) {
  const world = makeWorld();
  const { context, page } = await openPage(browser, world, { viewport: { width: 1440, height: 900 }, touch: false });
  await openSheet(page, 'click');
  await checkLayout(page, 'click');
  await checkScript(page, world, 'click');
  await checkStates(page, world, 'click');
  assert.deepEqual(world.errors, []);
  await context.close();
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  try {
    for (const [name, test] of [['phone 390 touch', testPhone], ['computer 1440 mouse', testComputer], ['history reason in English', b => testHistoryLanguage(b, null, 'Script permissions revoked: The script changed')], ['history reason in Chinese', b => testHistoryLanguage(b, 'zh', '\u5df2\u64a4\u9500\u811a\u672c\u6743\u9650: \u811a\u672c\u5df2\u66f4\u6539')]]) {
      await test(browser);
      console.log(`  ${name}: ok`);
    }
    console.log('h5 attention grant browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
