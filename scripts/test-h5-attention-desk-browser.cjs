// The Desk view of T-Attention ("The desk on the page" in docs/design/attention-desk.md), in real Chromium with every route mocked and the stream faked.
// - 1440x900 (pointer): the sections and their counts, selection by a click and by J / K, an ask answered by an option and by a typed line (the request
//   bodies, the task leaving Your turn and the next one selected), the report's steps and All pass, Got it, Send back with a line, a line in a working
//   task, a finished task opened again by a line, the capture box for Mine with a time and for an assignee, Hand out from Mine, the More menu, a task of
//   another engine that cannot be answered, the empty state.
// - 390x844 and 320x700 (touch): the tabs, the cards, the sub-page and back, the speak box, the add sheet, 44px targets.
// - A pass in Chinese that fails on untranslated text of the desk.
// H5_SHOT_DIR=<dir> saves screenshots.
'use strict';
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');

const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const pageErrors = [];
const ago = minutes => new Date(Date.now() - minutes * 60000).toISOString();

const ASSIGNEES = ['TAGENT', 'TBROWSER', 'VPN', 'Ops', 'Helper'].map((name, index) => ({
  id: `as_${index + 1}`, name, short: name.slice(0, 3).toUpperCase(), session: { instance: 'i1', task: '1', terminal: `t${index + 1}` }, tags: index ? [] : ['desktop'], order: index,
}));
const session = terminal => ({ tagent: { task_id: '1', terminal_id: terminal } });
const by = (assignee, terminal, extra = {}) => ({ assignee, ...session(terminal), ...extra });
let ids = 0;
const item = (title, status, minutes, extra = {}) => {
  ids += 1;
  return { id: ids, title, status, priority: 'none', source: 'cli', updated_at: ago(minutes), created_at: ago(minutes + 60), context: {}, ...extra };
};

function freshItems() {
  ids = 0;
  const later = new Date(Date.now() + 2 * 86400000);
  return [
    item('Input line of a plain shell terminal', 'waiting_user', 3, {
      context: by('as_1', 't1', {
        ask: {
          id: 'ask_1', at: ago(3), question: 'Programs such as vim and tmux show no prompt we can find. Keep the old input box for them?',
          why: 'The new input line covers the prompt row. These full-screen programs have none, so it has nowhere to go. The other two steps are done and their tests pass.',
          options: [
            { label: 'Keep the old box', then: 'You can still type in these programs, but there are two kinds of input.', recommended: true },
            { label: 'Show no input box', then: 'One look everywhere; only the program\u2019s own keyboard can type.' },
            { label: 'Leave it for now', then: 'Recorded as a known limit, to discuss later.' },
          ],
          unanswered: 'It stops at this step and waits. What is finished is not affected.',
        },
      }),
    }),
    item('Queue new messages while a sub-agent runs', 'waiting_user', 12, {
      context: by('as_1', 't1', { ask: { id: 'ask_2', at: ago(12), question: 'Go ahead with this plan?', plan: '1. Keep a queue.\n2. Show its length.\n3. Send when the turn ends.', options: [{ label: 'Approve', recommended: true }, { label: 'Change it' }] } }),
    }),
    item('Copy and Retry closer together in a chat', 'review', 60, {
      context: by('as_1', 't2', {
        report: {
          id: 'rep_1', at: ago(60), conclusion: 'Released v2.364.10: on a phone the two buttons under the last answer are 32px apart instead of 48px.',
          did: ['Moved the buttons into one row', 'Kept their 44px targets'], verified: ['Phone tests at 390px and 320px pass'], unverified: ['A real iPhone'],
          needs: [{ text: 'Open a chat on your phone', done: false }, { text: 'Tap Copy', done: false }, { text: 'Tap Retry', done: false }],
          outputs: [{ label: 'v2.364.10', url: 'https://example.test/release' }, { label: 'notes.md' }],
        },
      }),
    }),
    item('Why K01 went offline last night', 'review', 130, {
      context: by('as_4', 't4', { report: { id: 'rep_2', at: ago(130), conclusion: 'Not a fault: K01 slept at 02:10 and the tunnel closed 30 seconds later.', did: ['Read the system log'], verified: ['The sleep time matches the tunnel log'], unverified: [], needs: [], outputs: [] } }),
    }),
    item('Renew the domain', 'todo', 200, { schedule: { kind: 'once' }, schedule_state: 'due', notes: 'Due on 01-05. Renew it for a year at the registrar.' }),
    item('Android VPN: read very long configurations', 'working', 12, { context: by('as_3', 't3'), custom_status: '2/3', notes: 'Running the tests' }),
    item('Export a mind map as OPML', 'working', 5, { context: by('as_1', 't1'), custom_status: '1/2', notes: 'Editing 4 files' }),
    item('Sync browser bookmarks', 'working', 31, { context: by('as_2', 't2'), custom_status: '3/3', notes: 'Waiting for CI' }),
    item('Sort last week\u2019s report material', 'working', 2, { context: by('as_5', 't5'), custom_status: '1/1', notes: 'Reading 14 records' }),
    item('Replace the disk of K01', 'todo', 500),
    item('Read the design review notes', 'todo', 600, { due_date: `${later.getFullYear()}-${String(later.getMonth() + 1).padStart(2, '0')}-${String(later.getDate()).padStart(2, '0')}` }),
    item('Think about the next step of T-Attention', 'todo', 700),
    item('Pause requests every Tuesday', 'todo', 900, { schedule: { kind: 'repeat', freq: 'weekly', time: '09:00', weekdays: [2] }, schedule_state: 'waiting', next_at: new Date(Date.now() + 3 * 86400000).toISOString() }),
    item('Look at the VPN log analysis', 'todo', 900, { schedule: { kind: 'once', at: `${new Date(Date.now() + 86400000).toISOString().slice(0, 10)}T09:00` }, schedule_state: 'waiting', next_at: new Date(Date.now() + 86400000).toISOString() }),
    ...['Fix the clipboard history', 'Release v2.364.10', 'Translate the settings', 'Tidy the worktrees', 'Update the listener', 'Check the CI log', 'Archive old tasks'].map((title, index) => item(title, 'done', index + 1, { result: 'Done and verified.', ...(index ? {} : { context: by('as_1', 't1') }) })),
  ];
}

const EVENTS = {
  7: () => [
    { id: 30, item_id: 7, at: ago(4), type: 'activity', actor: 'claude', data: { kind: 'turn_end', text: '' } },
    { id: 20, item_id: 7, at: ago(40), type: 'activity', actor: 'claude', data: { kind: 'turn_end', text: '' } },
    { id: 10, item_id: 7, at: ago(50), type: 'activity', actor: 'user', data: { kind: 'prompt', text: 'Export a mind map as OPML, keeping the notes of each node.' } },
  ],
  1: () => [{ id: 3, item_id: 1, at: ago(900), type: 'activity', actor: 'user', data: { kind: 'prompt', text: 'A plain shell terminal shows the input line over its prompt too, as the Claude terminal does.' } }],
};

async function open(browser, { viewport, touch = false, lang = 'en', items = freshItems(), extra = [] } = {}) {
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS ? { deviceScaleFactor: 2 } : {}) });
  const page = await context.newPage();
  const db = { items: [...items, ...extra], calls: [], events: {}, run: 'sent' };
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(value => {
    if (value === 'zh') localStorage.setItem('ta-lang', 'zh');
    localStorage.setItem('h5-attention-guide-open', '0');
    window.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() {} };
    window.streams = [];
    window.EventSource = class extends EventTarget {
      constructor(address) { super(); this.url = address; this.readyState = 0; window.streams.push(this); setTimeout(() => { this.readyState = 1; const event = new Event('open'); this.onopen?.(event); this.dispatchEvent(event); }, 50); }
      close() { this.readyState = 2; }
    };
  }, lang);
  await page.addInitScript(activityStreamMock);
  const find = id => db.items.find(entry => String(entry.id) === String(id));
  const touchItem = entry => { entry.updated_at = new Date().toISOString(); return entry; };
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const address = new URL(request.url());
    const p = address.pathname;
    const method = request.method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) {
      const file = path.join(root, 'public', p);
      if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(file) });
    }
    if (p === '/api/remote-servers') return json([]);
    if (p === '/api/tasks' && method === 'GET') return json([{ id: 1, title: 'T-Agent', status: 'doing', work_dir: '/work' }]);
    if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (p === '/api/tasks/terminal-activity') return json({ 1: { t1: 'running', t2: 'running', t3: 'running', t4: 'idle', t5: 'running' } });
    if (p === '/api/tasks/terminal-subagents') return json({});
    if (p === '/api/tasks/1/terminals') return json(ASSIGNEES.map((entry, index) => ({ terminal_id: `t${index + 1}`, title: entry.name, agent: 'claude' })));
    if (!p.startsWith('/api/attention')) return json({ error: 'not mocked' }, 404);
    const body = request.postData() ? JSON.parse(request.postData()) : undefined;
    db.calls.push({ method, path: p, body });
    if (p === '/api/attention/assignees' && method === 'GET') return json({ assignees: ASSIGNEES, limits: {} });
    if (p === '/api/attention/assignees/commands/undo') return json({ ok: true });
    if (/^\/api\/attention\/assignees\/runs\//.test(p)) return json({ run_id: 'r', state: db.run });
    let match = p.match(/^\/api\/attention\/assignees\/(as_\d)\/commands$/);
    if (match) {
      const created = item(body.text, 'working', 0, { context: by(match[1], 't1') });
      db.items.push(created);
      return json({ filed: 'new', item: created, event: 1, run: { run_id: 'run-c', state: 'sent' } }, 202);
    }
    if (p === '/api/attention' && method === 'GET') return json({ items: db.items, host: 'T01', instance_id: 'i1' });
    if (p === '/api/attention' && method === 'POST') { const created = item(body.title, 'todo', 0, body.schedule ? { schedule: body.schedule, schedule_state: 'waiting', next_at: new Date(body.schedule.at).toISOString() } : {}); db.items.push(created); return json(created, 201); }
    if (p === '/api/attention/plugins') return json({ listeners: [], notifiers: [] });
    if (p === '/api/attention/settings/guide') return json({ closed: true });
    if (p === '/api/attention/updates') return json({ updates: [], unread: 0, total: 0 });
    match = p.match(/^\/api\/attention\/(\d+)(\/say|\/handout|\/report\/checks)?$/);
    if (!match) return json({ error: 'not mocked' }, 404);
    const entry = find(match[1]);
    if (!entry) return json({ error: 'NOT_FOUND' }, 404);
    if (!match[2] && method === 'GET') return json({ item: entry, events: (db.events[entry.id] || (EVENTS[entry.id] ? EVENTS[entry.id]() : [])) });
    if (!match[2] && method === 'PATCH') { Object.assign(entry, body); delete entry.activity; return json(touchItem(entry)); }
    if (match[2] === '/say') {
      const option = body.option === undefined ? null : entry.context.ask.options[body.option];
      const text = option ? option.label : body.text;
      db.events[entry.id] = [{ id: 100 + db.calls.length, at: new Date().toISOString(), type: 'activity', data: { kind: entry.context.ask ? 'answer' : 'instruction', text, via: body.via, send_back: body.send_back } }, ...(db.events[entry.id] || (EVENTS[entry.id] ? EVENTS[entry.id]() : []))];
      const { ask, report, ...rest } = entry.context;
      Object.assign(entry, { status: 'working', context: rest });
      return json({ kind: ask ? 'answer' : 'instruction', item: touchItem(entry), event: 100, run: { run_id: 'run-s', state: db.run } }, 202);
    }
    if (match[2] === '/handout') { Object.assign(entry, { status: 'working', context: by(body.assignee, 't1') }); return json({ item: touchItem(entry), run: { run_id: 'run-h', state: 'sent' } }, 202); }
    entry.context.report.needs[body.index].done = body.done;
    return json({ item: touchItem(entry) });
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().attention && window.H5UI.get().attention.status === 'ready');
  await page.evaluate(() => window.H5UI.actions.openAttention());
  await page.locator('#h5-attention-view').waitFor({ state: 'visible' });
  await page.locator('.h5-desk').waitFor();
  await page.evaluate(() => window.activityStream.push('/api/tasks/terminal-activity/stream', { 1: { t1: 'running', t2: 'running', t3: 'running', t4: 'idle', t5: 'running' } }));
  await page.waitForTimeout(500);
  return { context, page, db };
}

const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.waitForTimeout(500); await page.screenshot({ path: path.join(SHOTS, name) }); } };
const height = locator => locator.evaluate(node => Math.round(node.getBoundingClientRect().height * 10) / 10);
const rows = (page, section) => page.locator(`.h5-desk-section[data-section="${section}"] .h5-desk-row`);
const titles = (page, section) => rows(page, section).locator('.h5-desk-row-title').allTextContents();
const posted = (db, suffix) => db.calls.filter(call => call.method === 'POST' && call.path.endsWith(suffix));
const selected = page => page.locator('.h5-desk-row[data-selected="true"] .h5-desk-row-title').textContent();
const paneTitle = page => page.locator('#h5-desk-pane .h5-desk-title').textContent();
const openRow = async (page, title) => { await page.locator('.h5-desk-row', { hasText: title }).locator('.h5-desk-open').click(); await page.waitForFunction(value => document.querySelector('#h5-desk-pane .h5-desk-title')?.textContent === value, title); };

async function pointerChecks(browser, lang) {
  const { context, page, db } = await open(browser, { viewport: { width: 1440, height: 900 }, lang });
  const en = lang === 'en';
  const prefix = `${lang}-computer`;
  assert.deepEqual(await page.locator('#h5-attention-view button').evaluateAll(nodes => nodes.map(node => node.dataset.value)), ['desk', 'all', 'calendar', 'updates']);
  assert.equal(await page.locator('#h5-attention-view [aria-pressed="true"]').getAttribute('data-value'), 'desk');
  assert.deepEqual(await page.locator('.h5-desk-section').evaluateAll(nodes => nodes.map(node => [node.dataset.section, node.querySelector('.h5-desk-count').textContent])),
    [['turn', '5'], ['progress', '4'], ['mine', '3'], ['scheduled', '2'], ['done', '7']]);
  assert.equal(await rows(page, 'done').count(), 0, 'Done today is folded');
  assert.equal(await height(rows(page, 'turn').first()), 32);
  assert.equal(await selected(page), 'Input line of a plain shell terminal');
  await page.locator('#h5-desk-pane .h5-desk-thread .h5-desk-line').first().waitFor();
  await shot(page, `${prefix}-ask.png`);
  // J and K walk the rows.
  await page.keyboard.press('j');
  assert.equal(await selected(page), 'Queue new messages while a sub-agent runs');
  await page.locator('#h5-desk-pane .h5-desk-plan').click();
  assert.match(await page.locator('#h5-desk-pane .h5-desk-plan-text').textContent(), /Keep a queue/);
  await page.keyboard.press('k');
  assert.equal(await selected(page), 'Input line of a plain shell terminal');
  assert.equal(await page.locator('#h5-desk-pane .h5-desk-main').count(), 1, 'one contained button');
  // An option answers; the task leaves Your turn and the next one is selected.
  await page.locator('#h5-desk-pane .h5-desk-option-button').first().click();
  await page.waitForFunction(() => document.querySelector('.h5-desk-row[data-selected="true"] .h5-desk-row-title')?.textContent.startsWith('Queue new'));
  assert.deepEqual(posted(db, '/1/say')[0].body, { option: 0, via: 'text' });
  // A typed line answers too.
  await page.locator('#h5-desk-say-input').fill('Approve, but keep it short.');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.h5-desk-row[data-selected="true"] .h5-desk-row-title')?.textContent.startsWith('Copy and Retry'));
  assert.deepEqual(posted(db, '/2/say')[0].body, { text: 'Approve, but keep it short.', via: 'text' });
  // The report: the steps, then All pass.
  const main = page.locator('#h5-desk-pane .h5-desk-block .h5-desk-main');
  assert.equal(await main.isDisabled(), true, 'every step first');
  await shot(page, `${prefix}-report.png`);
  for (let index = 0; index < 3; index += 1) await page.locator('#h5-desk-pane .h5-desk-tick input').nth(index).check();
  await page.waitForFunction(() => !document.querySelector('#h5-desk-pane .h5-desk-block .h5-desk-main').disabled);
  assert.deepEqual(posted(db, '/3/report/checks').map(call => call.body), [0, 1, 2].map(index => ({ index, done: true })));
  await main.click();
  await page.waitForFunction(() => document.querySelector('.h5-desk-row[data-selected="true"] .h5-desk-row-title')?.textContent.startsWith('Why K01'));
  assert.deepEqual(db.calls.filter(call => call.method === 'PATCH').at(-1).body, { status: 'done' });
  // Send back with a line.
  await page.locator('#h5-desk-pane [data-action="send-back"]').click();
  assert.equal(await page.locator('#h5-desk-pane .h5-desk-mode').count(), 1);
  await page.locator('#h5-desk-say-input').fill('Look at the tunnel log again.');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.h5-desk-row[data-selected="true"] .h5-desk-row-title')?.textContent === 'Renew the domain');
  assert.deepEqual(posted(db, '/4/say')[0].body, { text: 'Look at the tunnel log again.', via: 'text', send_back: true });
  // The last one of Your turn: done, and the one before is not selected by itself once nothing follows.
  await main.click();
  await page.locator('#h5-desk-empty').waitFor();
  await shot(page, `${prefix}-empty.png`);
  // A line in a working task, with its thread.
  await openRow(page, 'Export a mind map as OPML');
  await page.locator('#h5-desk-pane .h5-desk-thread [data-line="turns"]').waitFor();
  await page.locator('#h5-desk-say-input').fill('Keep the icons too.');
  await page.keyboard.press('Enter');
  await page.locator('#h5-desk-pane [data-line="me"]', { hasText: 'Keep the icons too.' }).waitFor();
  assert.deepEqual(posted(db, '/7/say')[0].body, { text: 'Keep the icons too.', via: 'text' });
  await shot(page, `${prefix}-thread.png`);
  // A finished task opens again by a line.
  await page.locator('.h5-desk-done-toggle').click();
  await openRow(page, 'Fix the clipboard history');
  await page.locator('#h5-desk-say-input').fill('It happens again.');
  await page.keyboard.press('Enter');
  await page.locator('.h5-desk-section[data-section="progress"] .h5-desk-row', { hasText: 'Fix the clipboard history' }).waitFor();
  // The capture box: Mine with a time, then an assignee.
  await page.keyboard.press('Escape');
  await page.locator('#h5-desk-capture-input').click();
  await page.locator('#h5-desk-capture-input').fill('Buy a new cable');
  await page.locator('#h5-desk-when').click();
  await page.locator('.h5-desk-when-choice[data-choice="tomorrow"]').click();
  await page.locator('#h5-desk-capture-send').click();
  await page.waitForFunction(() => !document.querySelector('#h5-desk-capture-input').value);
  const created = posted(db, '/api/attention').at(-1).body;
  assert.equal(created.title, 'Buy a new cable');
  assert.equal(created.schedule.kind, 'once');
  await page.locator('#h5-desk-to').click();
  await page.locator('.h5-desk-to-choice[data-value="as_3"]').click();
  assert.equal(await page.locator('#h5-desk-when').isDisabled(), true, 'a handed-out task starts now');
  await page.locator('#h5-desk-capture-input').fill('Check the VPN certificate');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.querySelector('#h5-desk-capture-input').value);
  assert.deepEqual(posted(db, '/as_3/commands')[0].body, { text: 'Check the VPN certificate', to: 'new', via: 'text' });
  // Hand out from Mine.
  await openRow(page, 'Replace the disk of K01');
  await page.locator('#h5-desk-pane .h5-desk-handout').click();
  await page.locator('.h5-desk-handout-choice[data-assignee="as_4"]').click();
  await page.locator('.h5-desk-section[data-section="progress"] .h5-desk-row', { hasText: 'Replace the disk' }).waitFor();
  assert.deepEqual(posted(db, '/10/handout')[0].body, { assignee: 'as_4' });
  // The More menu.
  await openRow(page, 'Sync browser bookmarks');
  await page.locator('#h5-desk-pane .h5-desk-more').click();
  assert.deepEqual(await page.locator('.h5-desk-menu [role="menuitem"]').evaluateAll(nodes => nodes.map(node => node.className.match(/h5-desk-[a-z-]+/)[0])),
    ['h5-desk-edit', 'h5-desk-open-session', 'h5-desk-delete']);
  await page.keyboard.press('Escape');
  if (!en) await assertChinese(page);
  await context.close();
}

// Nothing of the desk's own words is left in English (the fixtures' titles and the assignees' names are the person's).
async function assertChinese(page) {
  const own = ['Your turn', 'In progress', 'Scheduled', 'Planned', 'Done today', 'Earlier', 'Your answer', 'You are asked', 'Note it', 'Why it asks', 'Options', 'Recommended', 'If you do not answer', 'Show plan', 'Conclusion', 'What was done', 'Verified', 'Not verified', 'Needs you', 'Output', 'Got it', 'Say more', 'Send back', 'All pass', 'Problem', 'Hand out', 'Save', 'Nothing waits', 'Latest reply', 'Report', 'Plan', 'Question', 'Edit details', 'Open session', 'Delete', 'Mark as done', 'Write a task', 'Enter sends', 'Ask ', 'turns', 'Mine'];
  const text = await page.locator('#h5-attention-sheet').innerText();
  const fixtures = [...freshItems().map(entry => [entry.title, entry.notes, entry.result, JSON.stringify(entry.context)].join(' ')), 'Buy a new cable', 'Check the VPN certificate'].join(' ');
  const left = own.filter(word => text.includes(word) && !fixtures.includes(word));
  assert.deepEqual(left, [], `untranslated: ${left.join(', ')}`);
}

async function elsewhereChecks(browser) {
  // A read copy (another device's task): nothing that cannot work is offered.
  const copy = item('Answer me elsewhere', 'waiting_user', 1, { key: 'local:99', copy: true, context: by('as_1', 't1', { ask: { id: 'ask_9', question: 'Which one?', options: [{ label: 'A' }] } }) });
  copy.id = 99;
  const { context, page } = await open(browser, { viewport: { width: 1440, height: 900 }, extra: [copy] });
  await openRow(page, 'Answer me elsewhere');
  assert.equal(await page.locator('#h5-desk-say-input').count(), 0, 'no speak box');
  assert.equal(await page.locator('#h5-desk-pane .h5-desk-option-button').isDisabled(), true);
  assert.match(await page.locator('#h5-desk-pane .h5-desk-elsewhere').textContent(), /Open T-Attention on .* to answer this task/);
  await context.close();
}

async function touchChecks(browser, { width, height: tall }, lang) {
  const { context, page, db } = await open(browser, { viewport: { width, height: tall }, touch: true, lang });
  const prefix = `${lang}-phone${width === 390 ? '' : `-${width}`}`;
  assert.deepEqual(await page.locator('.h5-desk-tabs [role="tab"]').evaluateAll(nodes => nodes.map(node => node.dataset.tab)), ['turn', 'progress', 'mine', 'scheduled']);
  assert.equal(await page.locator('.h5-desk-card').count(), 5);
  await shot(page, `${prefix}-turn.png`);
  for (const selector of ['.h5-desk-tabs [role="tab"]', '.h5-desk-card-main', '.h5-desk-card-open']) {
    for (const node of await page.locator(selector).all()) assert.ok(await height(node) >= 43.99, `${selector} is a finger target`);
  }
  assert.equal(await page.evaluate(() => document.querySelector('.h5-desk').scrollWidth <= document.querySelector('.h5-desk').clientWidth), true, 'nothing sticks out');
  await page.locator('.h5-desk-card', { hasText: 'Input line' }).locator('.h5-desk-card-title').tap();
  await page.locator('#h5-desk-page .h5-desk-block').waitFor();
  await page.locator('#h5-desk-page #h5-desk-say-input').waitFor();
  await shot(page, `${prefix}-task.png`);
  assert.ok(await height(page.locator('#h5-desk-back')) >= 43.99);
  for (const node of await page.locator('#h5-desk-page .h5-desk-option-button, #h5-desk-page .h5-desk-send, #h5-desk-page .h5-desk-more').all()) assert.ok(await height(node) >= 43.99 || (await node.getAttribute('class')).includes('send'), 'a finger target');
  await page.locator('#h5-desk-back').tap();
  await page.locator('#h5-desk-page').waitFor({ state: 'detached' });
  // An option on the card answers it.
  await page.locator('.h5-desk-card', { hasText: 'Input line' }).locator('.h5-desk-card-main').tap();
  await page.waitForFunction(() => document.querySelectorAll('.h5-desk-card').length === 4);
  assert.deepEqual(posted(db, '/1/say')[0].body, { option: 0, via: 'text' });
  // The other tabs are rows.
  await page.locator('.h5-desk-tabs [data-tab="progress"]').tap();
  await page.locator('.h5-desk-row').first().waitFor();
  assert.equal(await height(page.locator('.h5-desk-row').first()), 44);
  await shot(page, `${prefix}-progress.png`);
  // The add sheet.
  await page.locator('#h5-attention-fab').tap();
  await page.locator('#h5-desk-capture[data-sheet]').waitFor();
  await page.locator('#h5-desk-capture-input').fill('Call the landlord');
  await shot(page, `${prefix}-add.png`);
  await page.locator('#h5-desk-capture-send').tap();
  await page.locator('#h5-desk-capture').waitFor({ state: 'hidden' });
  assert.equal(posted(db, '/api/attention').at(-1).body.title, 'Call the landlord');
  await context.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    await pointerChecks(browser, 'en');
    await elsewhereChecks(browser);
    await touchChecks(browser, { width: 390, height: 844 }, 'en');
    await touchChecks(browser, { width: 320, height: 700 }, 'en');
    if (SHOTS) await touchChecks(browser, { width: 390, height: 844 }, 'zh');
    await pointerChecks(browser, 'zh');
    assert.deepEqual(pageErrors, []);
    console.log('h5 attention desk: ok');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); if (pageErrors.length) console.error(pageErrors); process.exit(1); });
