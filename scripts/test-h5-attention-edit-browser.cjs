// The T-Attention edit view (EditDialog in scripts/h5-shell/AttentionDialogs.jsx) in real Chromium, with /api/attention* mocked by Playwright routes and the
// live stream (EventSource) stubbed in the page: the order of the fields (Title, Status / Priority / Due date, When, Notes, More, Sub-tasks, History)
// and the folded More section; the Reload line when the task changed on the server meanwhile (only the untouched fields are refreshed, Save sends only
// the touched ones); "Discard changes?" on Escape, Close and Cancel while a press outside does nothing; the "time has passed" line of the When form;
// Delete of a task with sub-tasks (Move the sub-tasks up a level, or delete them too; ?children=lift|delete); Add sub-task; the Parent search field
// (open tasks first with their path, finished ones dimmed, no self or sub-tasks, clearing is None); Move hidden for a scheduled task.
// An older engine without the delete choice is in test-h5-attention-remote-browser.cjs.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { openAttention } = require('./h5-phone-nav.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const AT = '2026-11-05T10:00:00Z';

const node = (id, title, status, parent, order, extra = {}) => ({
  id, title, status, parent_id: parent, sort_order: order, custom_status: null, result: null, priority: 'none', source: 'user', updated_at: AT, created_at: AT,
  schedule: null, then_action: null, next_at: null, schedule_state: null, runs: 0, notes: null, due_date: null, ...extra,
});
const ITEMS = () => [
  node(1, 'Release 2.186', 'todo', null, 90, { notes: 'Tag after the full test run.', due_date: '2026-12-24', link_url: 'https://example.test/release', link_label: 'Release page', custom_status: 'Waiting for review', result: 'Shipped' }),
  node(2, 'Write the notes', 'todo', 1, 80),
  node(3, 'Check the version fields', 'working', 1, 70),
  node(4, 'Push and verify', 'todo', 1, 60),
  node(5, 'Release checklist', 'todo', null, 50),
  node(8, 'Deep step', 'todo', 4, 45),
  node(6, 'Release 2.185', 'done', null, 10),
  node(9, 'Release 2.184 notes', 'done', 6, 9),
  node(7, 'Scheduled call', 'todo', null, 40, { schedule: { kind: 'once', at: '2026-12-24T09:00', tz: 'UTC' }, schedule_state: 'waiting', next_at: '2026-12-24T09:00:00.000Z' }),
];
// A server that cannot move or delete sub-tasks with a task: no capability, so the page keeps today's flow (confirm, then the 409).
async function openPage(browser, { viewport, touch = true, items = ITEMS(), zh = false, noMove = false }) {
  const scale = SHOTS && touch ? { deviceScaleFactor: 3 } : {};
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...scale });
  const page = await context.newPage();
  const errors = [];
  const calls = []; // { method, path, body } of every /api/attention request
  const db = { items, nextId: 100, failPatch: false, failMove: false, holdMove: null, noMove };
  page.on('pageerror', error => errors.push(error.message));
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
    window.emitChange = change => { const live = window.streams.filter(s => s.readyState === 1).at(-1); live.dispatchEvent(new MessageEvent('change', { data: JSON.stringify(change) })); };
    window.tones = 0;
    window.AudioContext = class {
      constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; }
      resume() { return Promise.resolve(); }
      createOscillator() { window.tones += 1; return { type: '', frequency: {}, connect() {}, start() {}, stop() {} }; }
      createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    };
    try { if (chinese) localStorage.setItem('ta-lang', 'zh'); } catch { /* none */ }
  }, { zh });
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const p = url.pathname;
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', p)) });
    if (p === '/api/remote-servers') return json([]);
    if (p === '/api/tasks' && method === 'GET') return json([{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }]);
    if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (p === '/api/tasks/1/terminals') return json([{ terminal_id: 't1', title: 'Terminal 1' }]);
    if (p.startsWith('/api/attention')) {
      const body = request.postData() ? JSON.parse(request.postData()) : undefined;
      calls.push({ method, path: p + url.search, body });
      if (p === '/api/attention' && method === 'GET') return json({ items: db.items, host: 'mac' });
      const move = p.match(/^\/api\/attention\/(\d+)\/move$/);
      if (move && method === 'POST') {
        if (db.noMove) return json({ error: 'not mocked' }, 404);
        if (db.holdMove) await db.holdMove;
        if (db.failMove) return json({ error: 'INTERNAL', message: 'The database is locked' }, 500);
        // The order as the server keeps it: the moved task between its neighbours of the group (integers, renumbered), or at the top with a status.
        const item = db.items.find(entry => entry.id === Number(move[1]));
        if (body.status) item.status = body.status;
        const group = db.items.filter(entry => entry.status === item.status && entry !== item).sort((a, b) => b.sort_order - a.sort_order);
        let at = 0;
        if (body.before !== undefined) at = group.findIndex(entry => entry.id === body.before);
        else if (body.after !== undefined) at = group.findIndex(entry => entry.id === body.after) + 1;
        else if (body.position === 'bottom') at = group.length;
        group.splice(at, 0, item);
        const changed = [];
        group.forEach((entry, index) => { const value = (group.length - index) * 10; if (entry.sort_order !== value) { entry.sort_order = value; changed.push(entry); } });
        return json({ item: { ...item }, items: changed.map(entry => ({ ...entry })) });
      }
      if (p === '/api/attention' && method === 'POST') {
        const made = node(db.nextId, body.title, 'todo', body.parent_id === undefined ? null : body.parent_id, 100, { updated_at: new Date().toISOString() });
        db.nextId += 1;
        db.items.push(made);
        return json({ ...made }, 201);
      }
      // Delete with Undo ("Deleting and undo" in docs/design/deleting-and-undo.md): the task is kept as it was until Undo.
      const undoable = p.match(/^\/api\/attention\/(\d+)\/(undoable-delete|undo-delete)$/);
      if (undoable && method === 'POST') {
        const id = Number(undoable[1]);
        if (undoable[2] === 'undoable-delete') {
          const item = db.items.find(entry => entry.id === id);
          if (!item) return json({ error: 'NOT_FOUND', message: 'Task not found' }, 404);
          if (db.items.some(entry => entry.parent_id === id)) return json({ error: 'DELETE_UNDO_UNSUPPORTED', message: 'Ask before this delete', reason: 'subtasks' }, 409);
          db.kept = { ...(db.kept || {}), [id]: item };
          db.items = db.items.filter(entry => entry.id !== id);
          return json({ ok: true, undo: { kind: 'attention-task', deleted_at: new Date().toISOString(), expires_at: new Date(Date.now() + 300000).toISOString(), window_ms: 300000 } });
        }
        const kept = db.kept && db.kept[id];
        if (!kept) return json({ error: 'DELETE_NOT_UNDOABLE', message: 'This delete can no longer be undone' }, 404);
        delete db.kept[id];
        db.items.push(kept);
        return json({ restored: true, item: { ...kept } });
      }
      const one = p.match(/^\/api\/attention\/(\d+)$/);
      if (one) {
        const id = Number(one[1]);
        const item = db.items.find(entry => entry.id === id);
        if (!item) return json({ error: 'NOT_FOUND', message: 'Not found' }, 404);
        if (method === 'GET') {
          const events = [
            // As the server stores them: a move is an update with data.move; the row buttons' notes are English activity notes.
            { id: 11, item_id: id, at: '2026-11-05T10:08:00Z', actor: 'user', type: 'activity', data: { kind: 'note', text: 'Rejected: Missing tests' } },
            { id: 10, item_id: id, at: '2026-11-05T10:07:00Z', actor: 'user', type: 'activity', data: { kind: 'note', text: 'Handled' } },
            { id: 9, item_id: id, at: '2026-11-05T10:06:00Z', actor: 'user', type: 'updated', data: { sort_order: 30, move: { before: 12 } } },
            { id: 8, item_id: id, at: '2026-11-05T10:05:00Z', actor: 'user', type: 'updated', data: { sort_order: 20, move: { after: 14 }, reason: 'drag' } },
            { id: 7, item_id: id, at: '2026-11-05T10:04:00Z', actor: 'user', type: 'updated', data: { sort_order: 3 } },
            { id: 6, item_id: id, at: '2026-11-05T10:03:00Z', actor: 'claude', type: 'updated', data: { parent_id: 10 } },
            { id: 5, item_id: id, at: '2026-11-05T10:02:00Z', actor: 'claude', type: 'updated', data: { result: 'Half done' } },
            { id: 4, item_id: id, at: '2026-11-05T10:01:00Z', actor: 'claude', type: 'updated', data: { custom_status: 'Blocked' } },
            { id: 1, item_id: id, at: '2026-11-05T10:00:00Z', actor: 'claude', type: 'created', data: null },
          ];
          return json({ item, events });
        }
        if (method === 'PATCH') {
          if (db.failPatch) return json({ error: 'INTERNAL', message: 'The database is locked' }, 500);
          const { activity: _a, ...fields } = body;
          Object.assign(item, fields, { updated_at: new Date().toISOString() });
          return json({ ...item });
        }
        if (method === 'DELETE') {
          const children = db.items.filter(entry => entry.parent_id === id).map(entry => entry.id);
          const mode = url.searchParams.get('children');
          if (children.length && !mode) return json({ error: 'HAS_CHILDREN', message: 'This task has sub-tasks', children }, 409);
          const doomed = new Set([id]);
          if (mode === 'delete') for (let again = true; again;) { again = false; for (const entry of db.items) if (!doomed.has(entry.id) && doomed.has(entry.parent_id)) { doomed.add(entry.id); again = true; } }
          else for (const entry of db.items) if (entry.parent_id === id) entry.parent_id = item.parent_id;
          db.items = db.items.filter(entry => !doomed.has(entry.id));
          return route.fulfill({ status: 204, body: '' });
        }
      }
      return json({ error: 'not mocked' }, 404);
    }
    return json({ error: 'not mocked' }, 404);
  });
  await page.addInitScript(() => { if (!localStorage.getItem('h5-attention-view')) localStorage.setItem('h5-attention-view', 'all'); }); // the List view, not the Desk
  await page.goto(`${ORIGIN}/h5`);
  // A terminal open, so the phone task sheet has gone and the bottom bar is there.
  const how = touch ? 'tap' : 'click';
  const terminal = page.locator('#h5-tasks .h5-terminal-list[data-task="local|1"] .h5-terminal-main').first();
  if (!(await terminal.isVisible())) await page.locator('.h5-task-item', { hasText: 'Fix login' })[how]();
  await terminal[how]();
  await page.waitForFunction(() => innerWidth >= 900 || !document.body.classList.contains('h5-tasks-open') && Math.abs(document.getElementById('h5-app').getBoundingClientRect().left) < 0.5 && innerWidth >= document.getElementById('h5-app').getBoundingClientRect().right - 0.5);
  await page.waitForFunction(() => window.H5UI && window.streams.length >= 1);
  return { context, page, errors, calls, db };
}

// The sheet open and settled.
async function openSheet(page, how) {
  if (how === 'click' && await page.locator('#h5-more').isVisible()) await page.locator('#h5-more').click(); // a computer: T-Attention is in More tools
  await openAttention(page, how);
  await page.locator('#h5-more-menu .MuiBackdrop-root').waitFor({ state: 'hidden' }); // the closing menu no longer takes the pointer
  await page.locator('#h5-attention-sheet .h5-attention-panel').waitFor({ state: 'visible' });
  await page.waitForFunction(() => { const node = document.querySelector('#h5-attention-sheet .h5-attention-panel'); return node && ['none', 'matrix(1, 0, 0, 1, 0, 0)'].includes(getComputedStyle(node).transform); });
  await page.locator('#h5-attention-sheet .h5-attention-row').first().waitFor();
}
const SHEET = '#h5-attention-sheet';
const idsIn = (page, group) => page.evaluate(([sheet, key]) => [...document.querySelectorAll(`${sheet} .h5-attention-group[data-group="${key}"] .h5-attention-row`)].map(node => Number(node.dataset.id)), [SHEET, group]);
const row = (page, id) => page.locator(`#h5-attention-body .h5-attention-row[data-id="${id}"]`); // not the floating copy
const nodeOf = (page, id) => page.locator(`#h5-attention-body .h5-attention-node[data-id="${id}"]`);
const notice = page => page.locator('.h5-notice .h5-notice-message');
const moves = calls => calls.filter(call => call.method === 'POST' && /\/move$/.test(call.path)).map(call => [Number(call.path.split('/')[3]), call.body]);
const patches = calls => calls.filter(call => call.method === 'PATCH').map(call => [Number(call.path.split('/')[3]), call.body]);
const ids = locator => locator.evaluateAll(list => list.map(el => Number(el.dataset.id)));
const tops = (page, selectors) => page.evaluate(list => list.map(selector => { const el = document.querySelector(selector); return el ? Math.round(el.getBoundingClientRect().top) : null; }), selectors);
const dialogs = page => page.locator('#h5-attention-edit .MuiDialog-paper');
const openEdit = async (page, id) => {
  await row(page, id).locator('.h5-attention-open').click();
  await dialogs(page).waitFor({ state: 'visible' });
};
const descendants = (items, id) => items.filter(entry => entry.parent_id === id).flatMap(entry => [entry.id, ...descendants(items, entry.id)]);

// The dialog plays its exit: it is still in the page a moment after it is closed, and gone after ("One dialog pattern" in docs/design/page-dialogs.md).
async function closesWithExit(page, button, dialog) {
  const held = await page.evaluate(([press, box]) => { document.querySelector(press).click(); return new Promise(done => setTimeout(() => done(Boolean(document.querySelector(box))), 30)); }, [button, dialog]);
  assert.ok(held, `${dialog} plays its exit`);
  await page.locator(dialog).waitFor({ state: 'detached' });
}

async function testEdit(browser) {
  const { context, page, errors, calls, db } = await openPage(browser, { viewport: { width: 1440, height: 900 }, touch: false });
  await openSheet(page, 'click');
  const edit = dialogs(page);

  // 1. The order, and More folded.
  await openEdit(page, 1);
  const order = await tops(page, ['#h5-attention-edit-name', '#h5-attention-edit-status', '#h5-attention-edit-priority', '#h5-attention-edit-due', '#h5-attention-edit-due-help', '#h5-attention-schedule', '#h5-attention-edit-notes', '#h5-attention-edit-more-toggle', '#h5-attention-edit-children', '#h5-attention-history-title']);
  assert.ok(order.every(value => value !== null), `every part is there: ${order}`);
  assert.ok(Math.abs(order[1] - order[2]) <= 2 && Math.abs(order[2] - order[3]) <= 2, 'Status, Priority and Due date share a row');
  assert.ok(order[0] < order[1] && order[3] < order[4] && order[4] < order[5] && order[5] < order[6] && order[6] < order[7] && order[7] < order[8] && order[8] < order[9], `the order: ${order}`);
  assert.equal(await page.locator('#h5-attention-edit-due-help').textContent(), 'Due date is a day without a reminder. To be reminded at a time, use When \u203a Once.');
  assert.equal(await page.locator('#h5-attention-edit-more-toggle').getAttribute('aria-expanded'), 'false');
  assert.match(await page.locator('#h5-attention-edit-more-toggle').textContent(), /Link, custom status, result, parent/);
  assert.equal(await page.locator('#h5-attention-edit-link-url, #h5-attention-edit-custom, #h5-attention-edit-result, #h5-attention-edit-parent').count(), 0, 'folded: no field');
  await page.locator('#h5-attention-edit-more-toggle').click();
  assert.equal(await page.locator('#h5-attention-edit-link-url').inputValue(), 'https://example.test/release');
  assert.equal(await page.locator('#h5-attention-edit-link-label').inputValue(), 'Release page');
  assert.equal(await page.locator('#h5-attention-edit-custom').inputValue(), 'Waiting for review');
  assert.equal(await page.locator('#h5-attention-edit-result').inputValue(), 'Shipped');
  assert.equal(await page.locator('#h5-attention-edit-parent').inputValue(), '');
  assert.equal(await page.locator('#h5-attention-edit-reload').count(), 0, 'no Reload line while nothing changed');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'h5-attention-edit-more.png') });
  await page.locator('#h5-attention-edit-more-toggle').click();
  await page.locator('#h5-attention-edit-link-url').waitFor({ state: 'detached' });

  // 2. The Reload line: the task changes on the server while the view is open.
  await page.locator('#h5-attention-edit-name').fill('Release 2.186 final');
  const live = db.items.find(entry => entry.id === 1);
  const moved = { ...live, status: 'review', notes: 'Changed elsewhere', updated_at: new Date().toISOString() };
  Object.assign(live, moved);
  await page.evaluate(([change]) => window.emitChange(change), [{ kind: 'updated', item: moved, previous: { ...moved, status: 'todo' }, event: { actor: 'claude', type: 'status' } }]);
  await page.locator('#h5-attention-edit-reload').waitFor();
  assert.equal(await page.locator('#h5-attention-edit-reload').textContent(), 'This task changed while you were editing' + 'Reload');
  const bg = await page.locator('#h5-attention-edit-reload').evaluate(el => getComputedStyle(el).backgroundColor);
  assert.notEqual(bg, 'rgba(0, 0, 0, 0)', 'the notice colour');
  assert.equal(await page.locator('#h5-attention-edit-notes').inputValue(), 'Tag after the full test run.', 'nothing is refreshed until Reload');
  await page.locator('#h5-attention-edit-reload-button').click();
  await page.locator('#h5-attention-edit-reload').waitFor({ state: 'detached' });
  assert.equal(await page.locator('#h5-attention-edit-name').inputValue(), 'Release 2.186 final', 'the touched field is kept');
  assert.equal(await page.locator('#h5-attention-edit-notes').inputValue(), 'Changed elsewhere', 'the untouched field is refreshed');
  assert.equal(await page.locator('#h5-attention-edit-status').inputValue(), 'review');
  await page.locator('#h5-attention-edit-save').click();
  await edit.waitFor({ state: 'hidden' });
  assert.deepEqual(patches(calls).at(-1), [1, { title: 'Release 2.186 final' }], 'Save sends only the touched field');

  // 3. Discard changes?: no edits closes at once; with edits a press outside does nothing, Escape, Close and Cancel ask.
  await openEdit(page, 5);
  await page.keyboard.press('Escape');
  await edit.waitFor({ state: 'hidden' });
  await openEdit(page, 5);
  await page.locator('#h5-attention-edit-notes').fill('Half written');
  await page.mouse.click(5, 5); // a press outside
  await page.waitForTimeout(400);
  assert.ok(await edit.isVisible(), 'a press outside does nothing');
  assert.equal(await page.locator('#h5-attention-discard').count(), 0, 'and asks nothing');
  await page.keyboard.press('Escape');
  await page.locator('#h5-attention-discard .MuiDialog-paper').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-attention-discard-keep', null, { timeout: 5000 }); // a destructive question starts on Cancel
  assert.equal(await page.locator('#h5-attention-discard-title').textContent(), 'Discard changes?');
  assert.equal(await page.locator('#h5-attention-discard-text').textContent(), 'Your edits to this task are not saved.');
  assert.deepEqual(await page.locator('#h5-attention-discard .MuiDialogActions-root button').allTextContents(), ['Keep editing', 'Discard']);
  assert.ok((await page.locator('#h5-attention-discard-confirm').getAttribute('class')).includes('MuiButton-colorError'), 'the error colour');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'h5-attention-edit-discard.png') });
  await page.keyboard.press('Escape'); // Escape on this dialog keeps editing
  await page.locator('#h5-attention-discard').waitFor({ state: 'detached' });
  assert.equal(await page.locator('#h5-attention-edit-notes').inputValue(), 'Half written');
  await page.locator('#h5-attention-edit-close').click();
  await page.locator('#h5-attention-discard-keep').click();
  await page.locator('#h5-attention-discard').waitFor({ state: 'detached' });
  await page.locator('#h5-attention-edit-cancel').click();
  await page.locator('#h5-attention-discard-confirm').click();
  await edit.waitFor({ state: 'hidden' });
  assert.equal(patches(calls).length, 1, 'nothing was saved');

  // 4. A time that has passed (the When form, shared with New event).
  await openEdit(page, 5);
  await page.locator('#h5-attention-when [data-value="once"]').click();
  assert.equal(await page.locator('#h5-attention-schedule-past').count(), 0, 'a new Once starts in the future');
  await page.locator('#h5-attention-once-date').fill('2020-01-01');
  await page.locator('#h5-attention-schedule-past').waitFor();
  assert.equal((await page.locator('#h5-attention-schedule-past').textContent()).trim(), 'This time has passed. It will remind you at once.');
  assert.notEqual(await page.locator('#h5-attention-schedule-past').evaluate(el => getComputedStyle(el).color), await page.locator('#h5-attention-edit-due-help').evaluate(el => getComputedStyle(el).color), 'the warning colour');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'h5-attention-edit-past.png') });
  await page.locator('#h5-attention-once-date').fill('2099-01-01');
  await page.locator('#h5-attention-schedule-past').waitFor({ state: 'detached' });
  await page.locator('#h5-attention-edit-cancel').click();
  await page.locator('#h5-attention-discard-confirm').click();
  await edit.waitFor({ state: 'hidden' });

  // 5. Move up / down / to top are hidden for a scheduled task and shown for a plain one.
  await openEdit(page, 7);
  assert.equal(await page.locator('#h5-attention-edit-move').count(), 0, 'a scheduled task is listed by time');
  await closesWithExit(page, '#h5-attention-edit-close', '#h5-attention-edit');
  await openEdit(page, 5);
  assert.equal(await page.locator('#h5-attention-move-up').count(), 1);

  // 6. The Parent search field.
  await page.locator('#h5-attention-edit-more-toggle').click();
  const parent = page.locator('#h5-attention-edit-parent');
  await parent.click();
  const popper = page.locator('.MuiAutocomplete-popper');
  await popper.waitFor();
  const listed = await ids(popper.locator('li[data-id]'));
  assert.deepEqual(listed.slice(0, -2), listed.slice(0, -2).filter(id => ![6, 9].includes(id)), 'open tasks first');
  assert.deepEqual(listed.slice(-2).sort(), [6, 9], 'then the finished ones');
  assert.ok(!listed.includes(5), 'not the task itself');
  assert.equal(await popper.locator('.h5-attention-parent-group').textContent(), 'Finished');
  assert.equal(await popper.locator('li[data-id="8"] > div > div').last().textContent(), 'Release 2.186 final \u203a Push and verify \u203a Deep step');
  assert.equal(await popper.locator('li[data-id="1"] > div > div').last().textContent(), 'Top level');
  assert.equal(await popper.locator('li[data-id="9"]').getAttribute('data-finished'), 'true');
  assert.equal(await popper.locator('li[data-id="9"]').evaluate(el => getComputedStyle(el).opacity), '0.6', 'dimmed');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'h5-attention-edit-parent.png') });
  await parent.fill('rel');
  const typed = await popper.locator('li[data-id]').evaluateAll(list => list.map(el => el.querySelector('div > div').textContent));
  assert.ok(typed.length >= 3 && typed.every(title => /rel/i.test(title)), `typing filters by title: ${typed}`);
  await popper.locator('li[data-id="1"]').click();
  assert.equal(await parent.inputValue(), 'Release 2.186 final');
  await page.locator('#h5-attention-edit-save').click();
  await edit.waitFor({ state: 'hidden' });
  assert.deepEqual(patches(calls).at(-1), [5, { parent_id: 1 }]);
  // Clearing the field is None (top level); the task and its sub-tasks are not offered.
  await openEdit(page, 5);
  await page.locator('#h5-attention-edit-more-toggle').click();
  assert.equal(await parent.inputValue(), 'Release 2.186 final');
  await parent.fill('');
  await page.locator('#h5-attention-edit-save').click();
  await edit.waitFor({ state: 'hidden' });
  assert.deepEqual(patches(calls).at(-1), [5, { parent_id: null }]);
  await openEdit(page, 1);
  await page.locator('#h5-attention-edit-more-toggle').click();
  await parent.click();
  const own = await ids(page.locator('.MuiAutocomplete-popper li[data-id]'));
  assert.ok(![1, 2, 3, 4, 8].some(id => own.includes(id)), `no self or sub-task: ${own}`);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await edit.waitFor({ state: 'hidden' });

  // 7. Add sub-task.
  await openEdit(page, 1);
  const before = (await ids(page.locator('#h5-attention-edit-children .h5-attention-child'))).length;
  await page.locator('#h5-attention-subtask-add').click();
  await page.locator('#h5-attention-subtask-input').waitFor();
  await page.keyboard.press('Escape'); // cancels the field only
  await page.locator('#h5-attention-subtask-input').waitFor({ state: 'detached' });
  assert.ok(await edit.isVisible(), 'the edit view stays');
  await page.locator('#h5-attention-subtask-add').click();
  await page.locator('#h5-attention-subtask-input').fill('Tag the release');
  await page.keyboard.press('Enter');
  await page.waitForFunction(count => document.querySelectorAll('#h5-attention-edit-children .h5-attention-child').length === count, before + 1);
  assert.deepEqual(calls.filter(call => call.method === 'POST').at(-1).body, { title: 'Tag the release', parent_id: 1 });
  assert.ok((await page.locator('#h5-attention-edit-children .h5-attention-child').allTextContents()).some(text => text.startsWith('Tag the release')), 'shown at once');
  assert.equal(await page.locator('#h5-attention-subtask-input').inputValue(), '', 'the field stays for the next one');
  await page.keyboard.press('Escape'); // closes the field
  await page.locator('#h5-attention-subtask-input').waitFor({ state: 'detached' });
  await page.keyboard.press('Escape');
  await edit.waitFor({ state: 'hidden' });

  // 8. Delete a task with sub-tasks: lift (the default), then delete them too.
  await openEdit(page, 4);
  await page.locator('#h5-attention-edit-delete').click();
  assert.equal(await page.locator('#h5-attention-delete-title').textContent(), 'Delete this task?');
  assert.equal(await page.locator('#h5-attention-delete .MuiDialogContentText-root').first().textContent(), 'Push and verify');
  assert.equal(await page.locator('#h5-attention-delete-text').textContent(), 'It has 1 sub-task.');
  assert.deepEqual(await page.locator('#h5-attention-delete .MuiFormControlLabel-label').allTextContents(), ['Move the sub-tasks up a level', 'Delete the sub-task too']);
  assert.equal(await page.locator('#h5-attention-delete input[value="lift"]').isChecked(), true);
  assert.equal(calls.filter(call => call.method === 'DELETE').length, 0, 'nothing is sent before the confirm');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'h5-attention-edit-delete.png') });
  await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-attention-delete-cancel', null, { timeout: 5000 }); // a destructive question starts on Cancel
  await page.locator('#h5-attention-delete-confirm').click();
  await edit.waitFor({ state: 'hidden' });
  assert.equal(calls.filter(call => call.method === 'DELETE').at(-1).path, '/api/attention/4?children=lift');
  assert.equal(await row(page, 4).count(), 0);
  assert.equal(db.items.find(entry => entry.id === 8).parent_id, 1, 'the sub-task went up a level');
  await page.waitForFunction(() => document.querySelector('#h5-attention-body .h5-attention-node[data-id="8"]'));
  const all = descendants(db.items, 1);
  await openEdit(page, 1);
  await page.locator('#h5-attention-edit-delete').click();
  assert.equal(await page.locator('#h5-attention-delete-text').textContent(), `It has ${all.length} sub-tasks.`);
  await page.locator('#h5-attention-delete input[value="delete"]').check();
  assert.equal(await page.locator('#h5-attention-delete .MuiFormControlLabel-label').last().textContent(), `Delete the ${all.length} sub-tasks too`);
  await page.locator('#h5-attention-delete-confirm').click();
  await edit.waitFor({ state: 'hidden' });
  assert.equal(calls.filter(call => call.method === 'DELETE').at(-1).path, '/api/attention/1?children=delete');
  for (const id of [1, ...all]) assert.equal(await row(page, id).count(), 0, `task ${id} is gone`);
  assert.equal(await row(page, 5).count(), 1, 'the others stay');

  // 9. A task without sub-tasks: deleted at once with no question, the capsule "Task deleted" with Undo, which puts it back in its place.
  const shownOrder = await page.locator('#h5-attention-body .h5-attention-node').evaluateAll(list => list.map(el => el.dataset.id));
  await openEdit(page, 5);
  await page.locator('#h5-attention-edit-delete').click();
  await edit.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#h5-attention-delete').count(), 0, 'no question');
  assert.equal(calls.filter(call => call.method === 'POST').at(-1).path, '/api/attention/5/undoable-delete');
  assert.equal(calls.filter(call => call.method === 'DELETE' && call.path.startsWith('/api/attention/5')).length, 0, 'not the plain delete');
  await page.waitForFunction(() => !document.querySelector('#h5-attention-body .h5-attention-node[data-id="5"]'));
  const capsule = page.locator('.h5-notice-capsule', { hasText: 'Task deleted' });
  await capsule.waitFor();
  assert.equal(await capsule.getAttribute('role'), 'status', 'announced');
  if (SHOTS) { await page.waitForTimeout(450); await page.screenshot({ path: path.join(SHOTS, 'h5-attention-deleted-undo.png') }); } // after the entry animation
  await capsule.locator('.h5-notice-action-button[data-action="Undo"]').click();
  await page.waitForFunction(() => document.querySelector('#h5-attention-body .h5-attention-node[data-id="5"]'));
  assert.equal(calls.filter(call => call.method === 'POST').at(-1).path, '/api/attention/5/undo-delete');
  assert.deepEqual(await page.locator('#h5-attention-body .h5-attention-node').evaluateAll(list => list.map(el => el.dataset.id)), shownOrder, 'back in its place');
  assert.deepEqual(errors, []);
  await context.close();
  console.log('  edit view: ok');
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await testEdit(browser);
  } finally {
    await browser.close();
  }
  console.log('h5 attention edit browser test passed');
})().catch(error => { console.error(error); process.exit(1); });
