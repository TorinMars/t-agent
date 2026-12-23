// Topics linked to tasks in the map editor ("Topics linked to tasks" in docs/design/mind-maps.md) in real Chromium: the page with /api/mindmaps mocked
// and a stand-in for `options.tasks` (the page side of the task links is another module). Computer and touch phone; MINDMAP_SHOTS=<dir> saves pictures.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOT_DIR = process.env.MINDMAP_SHOTS || null;
const INSTANCE = 'inst-T';
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'; // the page takes Cmd for Mod on a Mac
const failures = [];
const pageErrors = [];
let currentCase = '';
const check = (ok, message) => { if (!ok) { failures.push(`${currentCase}: ${message}`); console.log(`  FAILED ${message}`); } };
const same = (actual, expected, message) => check(JSON.stringify(actual) === JSON.stringify(expected), `${message}: ${JSON.stringify(actual)} instead of ${JSON.stringify(expected)}`);

const KINDS = [
  [1, 'todo', 'Write the brief'], [2, 'working', 'Build the editor'], [3, 'waiting_user', 'Pick a name'], [4, 'review', 'Fix the login page'],
  [5, 'done', 'Ship version one'], [6, 'failed', 'Nightly backup'], [7, 'cancelled', 'Old idea'],
];
const STATES = [[8, 'loading', 'Loading one'], [9, 'offline', 'Offline one'], [10, 'missing', 'Gone one'], [11, 'unsupported', 'Old engine one']];
const ref = id => ({ instance: INSTANCE, id });
const topic = (id, text, extra = {}) => ({ id, topic: text, children: [], ...extra });
const map = children => ({ nodeData: topic('root', 'Plan', { children }), arrows: [], summaries: [], direction: 1 });
const allKinds = () => map([...KINDS, ...STATES].map(([id, key]) => topic(`t${id}`, `Topic ${key.replace('_', ' ')}`, { task: ref(id) })));

// The stand-in for the page's `options.tasks`, set up in the page. `window.T` is its control panel.
function standIn({ kinds, states, instance }) {
  const items = new Map();
  const make = (id, status, title, extra = {}) => ({ ref: { instance, id }, title, status, customStatus: null, result: null, reason: null, scheduleText: null, nextAt: null, needsYou: false, hasSession: false, link: null, ...extra });
  for (const [id, status, title] of kinds) items.set(id, { state: 'ok', item: make(id, status, title, status === 'review' ? { hasSession: true, customStatus: 'Ready to check', result: 'Both forms fixed' } : status === 'failed' ? { scheduleText: 'Every day 02:00' } : {}) });
  for (const [id, state, title] of states) items.set(id, { state, item: state === 'offline' ? make(id, 'working', title) : null });
  const listeners = new Set();
  let nextId = 100;
  window.T = {
    calls: [], available: true, failLink: false, listeners,
    set(id, state, status, extra = {}) { items.set(id, { state, item: state === 'missing' ? null : make(id, status, `Task ${id}`, extra) }); for (const listener of listeners) listener(); },
  };
  const note = (name, ...args) => window.T.calls.push([name, ...args]);
  window.T.api = {
    get available() { return window.T.available; },
    resolve: r => items.get(r.id) || { state: 'missing', item: null },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    list: () => [...items.values()].filter(entry => entry.state === 'ok' && !['done', 'cancelled'].includes(entry.item.status)).map(entry => entry.item),
    create({ title, notes, map: where }) { note('create', { title, notes, map: where }); const id = nextId++; items.set(id, { state: 'ok', item: make(id, 'todo', title) }); return Promise.resolve({ instance, id }); },
    link(r, where) { note('link', r, where); return window.T.failLink ? Promise.reject(new Error('The task cannot be changed now')) : Promise.resolve(); },
    unlink(r, where) { note('unlink', r, where); return window.T.failLink ? Promise.reject(new Error('The task cannot be changed now')) : Promise.resolve(); },
    open(r) { note('open', r); return Promise.resolve(); },
    openSession(r) { note('openSession', r); return true; },
    confirm(r) { note('confirm', r); return Promise.resolve(); },
    reject(r, reason) { note('reject', r, reason); return Promise.resolve(); },
  };
}

function createServer() {
  const maps = new Map();
  const log = [];
  const stamp = () => new Date().toISOString();
  const make = (id, title, data) => { const item = { id, title, data, revision: 1, created_at: stamp(), updated_at: stamp() }; maps.set(id, item); return item; };
  async function handle(route, request, pathname, json) {
    const method = request.method();
    const body = request.postData() ? JSON.parse(request.postData()) : undefined;
    log.push({ method, pathname, body });
    if (pathname === '/api/mindmaps' && method === 'GET') return json({ maps: [...maps.values()].map(({ data, ...rest }) => ({ ...rest, size: 10 })) });
    const found = pathname.match(/^\/api\/mindmaps\/([^/]+)$/);
    const item = found && maps.get(found[1]);
    if (!item) return json({ error: 'MINDMAP_NOT_FOUND' }, 404);
    if (method === 'PUT') { item.revision += 1; if (body.title !== undefined) item.title = body.title; if (body.data !== undefined) item.data = body.data; return json({ id: item.id, title: item.title, revision: item.revision, updated_at: stamp() }); }
    return json(item);
  }
  return { maps, log, make, handle };
}

// `tasks`: 'stand-in' (the default) or 'absent' (an older page).
async function openPage(browser, { touch = false, lang = 'en', tasks = 'stand-in', available = true, width = 1280, height = 800, data = allKinds() } = {}) {
  const context = await browser.newContext({ viewport: touch ? { width: 390, height: 844 } : { width, height }, isMobile: touch, hasTouch: touch, deviceScaleFactor: SHOT_DIR && touch ? 3 : 1 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN }).catch(() => {});
  if (lang === 'zh') await context.addCookies([{ name: 'ta-lang', value: 'zh', url: ORIGIN }]);
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(`${currentCase}: ${error.message}`));
  const server = createServer();
  server.make('m1', 'Plan', data);
  server.make('m2', 'Other map', map([topic('o1', 'Elsewhere')]));
  await page.addInitScript(language => {
    window.WebSocket = class { constructor() { this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); } send() {} close() { this.readyState = 3; } };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    localStorage.setItem('ta-lang', language);
    localStorage.setItem('h5-task:local', '1');
    localStorage.setItem('h5-terminal:local:1', 'h5-default');
  }, lang);
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname.startsWith('/api/mindmaps')) return server.handle(route, request, pathname, json);
    if (pathname === '/api/system/version') return json({ instance_id: INSTANCE });
    if (pathname === '/api/remote-servers') return json([]);
    if (pathname === '/api/tasks') return json([{ id: 1, title: 'Alpha', status: 'doing', work_dir: '/work/a' }]);
    if (pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (pathname === '/api/tasks/terminal-activity' || pathname === '/api/tasks/terminal-subagents') return json({});
    if (pathname === '/api/tasks/1/terminals') return json([{ terminal_id: 'h5-default', title: 'Terminal 1' }]);
    if (pathname === '/api/oss/config') return json({ enabled: false });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && typeof MindMap !== 'undefined');
  await page.evaluate(standIn, { kinds: KINDS, states: STATES, instance: INSTANCE });
  // The page's own task actions are replaced by a stand-in here (the real ones: scripts/test-h5-mindmap-task-e2e-browser.cjs).
  await page.evaluate(({ mode, on }) => {
    window.T.available = on;
    const real = MindMap.mount;
    MindMap.mount = (element, options) => {
      const view = real(element, { ...options, tasks: mode === 'absent' ? undefined : window.T.api });
      window.mmView = view;
      return view;
    };
  }, { mode: tasks, on: available });
  if (touch && await page.locator('#h5-tasks').isVisible().catch(() => false)) { await page.locator('#h5-close-tasks').tap(); await page.locator('#h5-tasks').waitFor({ state: 'hidden' }); }
  await page.evaluate(() => window.H5UI.actions.openMindmaps());
  await page.locator('.mm-row[data-id="m1"] .mm-row-open').click();
  await page.locator('.mm-canvas .me-tpc').first().waitFor();
  await settled(page);
  return { context, page, server };
}

const settled = page => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
const node = (page, id) => page.locator(`.mm-canvas .me-tpc[data-nodeid="me${id}"]`);
const marks = page => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.mm-canvas .me-tpc')].filter(el => el.querySelector('.mm-task')).map(el => {
  const mark = el.querySelector('.mm-task');
  return [el.nodeObj.id, [el.dataset.task, mark.dataset.mark, mark.textContent]];
})));
const menu = async (page, id) => { await node(page, id).click({ button: 'right', position: { x: 8, y: 8 } }); await page.locator('#mm-topic-note').waitFor(); };
const taskItems = page => page.evaluate(() => [...document.querySelectorAll('.mm-menu-item[id^="mm-task"]')].map(el => el.id.slice(8)));
const escape = async page => { await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.mm-dialog-wrap')); };
const calls = page => page.evaluate(() => window.T.calls.splice(0));
// The stored topic once a save with it arrived.
async function saved(server, test, what) {
  const find = (at, id) => (at.id === id ? at : (at.children || []).map(child => find(child, id)).find(Boolean));
  for (let i = 0; i < 200; i += 1) {
    const put = server.log.filter(entry => entry.method === 'PUT' && entry.pathname === '/api/mindmaps/m1').at(-1);
    if (put && test(id => find(put.body.data.nodeData, id), put.body)) return put.body;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  check(false, `no save arrived: ${what}`);
  return null;
}
const shot = async (page, name) => { if (SHOT_DIR) { fs.mkdirSync(SHOT_DIR, { recursive: true }); await settled(page); await page.screenshot({ path: path.join(SHOT_DIR, name) }); } };
const EXPECTED = {
  t1: ['todo', 'dot', ''], t2: ['working', 'dot', 'Working'], t3: ['waiting_user', 'dot', 'Needs you'], t4: ['review', 'dot', 'Review'], t5: ['done', 'check', ''],
  t6: ['failed', 'dot', 'Failed'], t7: ['cancelled', 'dash', ''], t8: ['loading', 'ring', ''], t9: ['offline', 'ring', ''], t10: ['missing', 'warning', 'Task not found'], t11: ['unsupported', 'ring', ''],
};

const cases = {
  async 'a map without links looks as before and offers two entries'(browser) {
    const { context, page } = await openPage(browser, { data: map([topic('a', 'First', { note: 'A note' }), topic('b', 'Second')]) });
    same(await marks(page), {}, 'no marks');
    same(await page.evaluate(() => [...document.querySelectorAll('.mm-canvas .me-tpc')].filter(el => el.dataset.task !== undefined).length), 0, 'no task data on topics');
    same(await node(page, 'a').getAttribute('title'), 'A note', 'the note tooltip stays');
    await menu(page, 'b');
    same(await taskItems(page), ['create', 'link'], 'the entries of a topic without a link');
    await context.close();
  },
  async 'without options.tasks nothing shows and a save keeps the field'(browser) {
    const { context, page, server } = await openPage(browser, { tasks: 'absent' });
    same(await marks(page), {}, 'no marks');
    await menu(page, 't2');
    same(await taskItems(page), [], 'no entries');
    await escape(page);
    await node(page, 't2').click({ position: { x: 8, y: 8 } });
    await page.keyboard.press('Tab');
    await page.locator('#input-box').waitFor();
    await page.keyboard.press('Enter');
    const body = await saved(server, find => find('t2').children.length === 1, 'the new subtopic');
    same(body && body.features, ['task', 'session', 'done'], 'the feature mark');
    same(body && body.data.nodeData.children[1].task, ref(2), 'the link is kept');
    await context.close();
  },
  async 'tasks not available: neutral marks and no entries'(browser) {
    const { context, page } = await openPage(browser, { available: false });
    const shown = await marks(page);
    check(Object.values(shown).length === 11 && Object.values(shown).every(([key, mark, word]) => key === 'unknown' && mark === 'ring' && word === ''), `neutral marks: ${JSON.stringify(shown)}`);
    same(await node(page, 't2').locator('.mm-task').getAttribute('role'), 'img', 'not a button');
    await menu(page, 't2');
    same(await taskItems(page), [], 'no entries');
    await context.close();
  },
  async 'every status and state has its mark, word, name and tooltip'(browser) {
    const { context, page } = await openPage(browser, { width: 1440, height: 900 });
    same(await marks(page), EXPECTED, 'the marks');
    same(await node(page, 't4').locator('.mm-task').getAttribute('aria-label'), 'Task: Review', 'the accessible name');
    same(await node(page, 't4').getAttribute('title'), 'Fix the login page\nReview \u00b7 Ready to check\nBoth forms fixed', 'the tooltip');
    same(await node(page, 't9').getAttribute('title'), 'Offline one\nOffline \u00b7 Working\nAs of an older copy', 'the tooltip of an old copy');
    check((await node(page, 't6').getAttribute('title')).includes('Every day 02:00'), 'the schedule is in the tooltip');
    const sizes = await page.evaluate(() => [...document.querySelectorAll('.mm-canvas .me-tpc')].filter(el => el.querySelector('.mm-task')).map(el => [el.offsetHeight, el.querySelector('.mm-task').offsetHeight, el.querySelector('.mm-task').offsetTop + el.querySelector('.mm-task').offsetHeight <= el.offsetHeight, el.scrollWidth <= el.clientWidth + 1]));
    check(sizes.every(([topicHeight, markHeight, within, fits]) => topicHeight <= 48 && markHeight === 18 && within && fits), `the mark stays inside the topic's line: ${JSON.stringify(sizes)}`);
    await shot(page, 'map-badges.png');
    // A change pushed by the task side updates the mark without a reload.
    await page.evaluate(() => window.T.set(2, 'ok', 'review'));
    await page.waitForFunction(() => document.querySelector('.me-tpc[data-nodeid="met2"] .mm-task').textContent === 'Review');
    await page.evaluate(() => window.T.set(2, 'ok', 'done'));
    await page.waitForFunction(() => document.querySelector('.me-tpc[data-nodeid="met2"] .mm-task').dataset.mark === 'check');
    await context.close();
  },
  async 'the marks in Chinese'(browser) {
    const { context, page } = await openPage(browser, { lang: 'zh', width: 1440, height: 900 });
    const words = Object.values(await marks(page)).map(entry => entry[2]).filter(Boolean);
    same(words, ['\u8fdb\u884c\u4e2d', '\u9700\u8981\u4f60', '\u5f85\u5ba1\u9605', '\u5931\u8d25', '\u4efb\u52a1\u4e0d\u5b58\u5728'], 'the words');
    await shot(page, 'map-badges-zh.png');
    await menu(page, 't4');
    const labels = await page.locator('.mm-menu-item[id^="mm-task"] .mm-menu-label').allTextContents();
    check(labels.slice(1).every(label => /[\u4e00-\u9fff]/.test(label)), `the entries are in Chinese: ${JSON.stringify(labels)}`);
    await context.close();
  },
  async 'create a task from a topic, then undo and redo'(browser) {
    const { context, page, server } = await openPage(browser, { data: map([topic('a', '**Bold** plan', { note: 'Some notes' })]) });
    await menu(page, 'a');
    await page.locator('#mm-task-create').click();
    await page.waitForFunction(() => document.querySelector('.me-tpc[data-nodeid="mea"] .mm-task'));
    same(await calls(page), [['create', { title: 'Bold plan', notes: 'Some notes', map: { instance: INSTANCE, map: 'm1', topic: 'a', title: 'Plan' } }]], 'the create call');
    const body = await saved(server, find => find('a').task, 'the link');
    same(body && [body.features, body.data.nodeData.children[0].task], [['task', 'session', 'done'], ref(100)], 'the saved body');
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    same(await calls(page), [['open', ref(100)]], 'the notice action opens the task');
    await page.locator('#mm-action-undo').click();
    await page.waitForFunction(() => !document.querySelector('.mm-task'));
    await page.locator('#mm-action-redo').click();
    await page.waitForFunction(() => document.querySelector('.mm-task'));
    await context.close();
  },
  async 'link through the dialog with search'(browser) {
    const { context, page, server } = await openPage(browser, { width: 1440, height: 900, data: map([topic('a', 'First'), topic('b', 'Second')]) });
    await menu(page, 'a');
    await page.locator('#mm-task-link').click();
    await page.locator('#mm-task-search').waitFor();
    same(await page.locator('.mm-task-pick').count(), 5, 'the open tasks');
    await shot(page, 'map-link-dialog.png');
    await page.keyboard.type('nothing at all');
    same(await page.locator('.mm-task-list').textContent(), 'No matching tasks', 'nothing matches');
    await page.locator('#mm-task-search').fill('login');
    same(await page.locator('.mm-task-pick .mm-menu-label').allTextContents(), ['Fix the login page'], 'filtered');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.me-tpc[data-nodeid="mea"] .mm-task'));
    same(await calls(page), [['link', ref(4), { instance: INSTANCE, map: 'm1', topic: 'a', title: 'Plan' }]], 'the link call');
    same(await page.evaluate(() => window.T.listeners.size), 1, 'the dialog stopped listening');
    await saved(server, find => find('a').task && find('a').task.id === 4, 'the picked task');
    // A rejected call keeps the topic and says so.
    await page.evaluate(() => { window.T.failLink = true; });
    await menu(page, 'b');
    await page.locator('#mm-task-link').click();
    await page.locator('.mm-task-pick').first().click();
    await page.getByText('The task cannot be changed now').waitFor();
    check(await node(page, 'b').locator('.mm-task').count() === 1, 'the link stays on the topic');
    // Nothing open: the empty state.
    await page.evaluate(() => { window.T.api.list = () => []; });
    await menu(page, 'a');
    await page.locator('#mm-task-unlink').click();
    await menu(page, 'a');
    await page.locator('#mm-task-link').click();
    same(await page.locator('.mm-task-list').textContent(), 'No open tasks', 'the empty state');
    await escape(page);
    await context.close();
  },
  async 'the entries of a linked topic call the task side'(browser) {
    const { context, page } = await openPage(browser, { width: 1440, height: 900 });
    await menu(page, 't4');
    same(await taskItems(page), ['info', 'open', 'session', 'confirm', 'reject', 'unlink'], 'a topic in review');
    check(await page.locator('#mm-task-info').isDisabled(), 'the first line is disabled');
    same(await page.locator('#mm-task-info').textContent(), 'Fix the login pageReview \u00b7 Ready to check', 'the first line');
    await shot(page, 'map-menu-linked.png');
    await page.locator('#mm-task-open').click();
    await menu(page, 't4');
    await page.locator('#mm-task-session').click();
    await menu(page, 't4');
    await page.locator('#mm-task-confirm').click();
    await menu(page, 't4');
    await page.locator('#mm-task-reject').click();
    check(await page.locator('.mm-dialog .mm-btn-primary').isDisabled(), 'no empty reason');
    await page.keyboard.type('Add a test');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('.mm-dialog-wrap'));
    same(await calls(page), [['open', ref(4)], ['openSession', ref(4)], ['confirm', ref(4)], ['reject', ref(4), 'Add a test']], 'the calls');
    await menu(page, 't2');
    same(await taskItems(page), ['info', 'open', 'unlink'], 'a working topic');
    await escape(page);
    await menu(page, 't10');
    same(await taskItems(page), ['info', 'link', 'unlink'], 'a missing task');
    await escape(page);
    // A click on the mark opens the task entries alone, and neither edits nor moves.
    await node(page, 't3').locator('.mm-task').click();
    await page.locator('#mm-task-open').waitFor();
    same(await page.locator('#mm-topic-note').count(), 0, 'only the task entries');
    await page.locator('#mm-task-unlink').click();
    await page.waitForFunction(() => !document.querySelector('.me-tpc[data-nodeid="met3"] .mm-task'));
    same(await calls(page), [['unlink', ref(3), { instance: INSTANCE, map: 'm1', topic: 't3', title: 'Plan' }]], 'the unlink call');
    same(await node(page, 't3').getAttribute('title'), null, 'the tooltip went with the link');
    await page.keyboard.press(`${MOD}+z`);
    await page.waitForFunction(() => document.querySelector('.me-tpc[data-nodeid="met3"] .mm-task'));
    await page.keyboard.press(`${MOD}+Shift+z`);
    await page.waitForFunction(() => !document.querySelector('.me-tpc[data-nodeid="met3"] .mm-task'));
    // The keyboard's way: More lists the topic menu's own entries, with its words and in its order.
    await node(page, 't2').click({ position: { x: 8, y: 8 } });
    await page.locator('#mm-more').click();
    same(await page.locator('.mm-more .mm-menu-item').evaluateAll(list => list.slice(0, list.findIndex(n => n.textContent === 'Note') + 1).filter(n => n.id !== 'mm-task-info').map(n => n.querySelector('.mm-menu-label')?.textContent ?? n.textContent)),
      ['Open task', 'Unlink task', 'Bind a session…', 'Note'], 'the task and session entries of the topic menu, then Note');
    await page.locator('.mm-more #mm-task-open').waitFor();
    // The entries from the topic menu are drawn like the rest of More.
    same(await page.locator('.mm-more .mm-menu-item:not(.mm-menu-item2)').evaluateAll(list => [...new Set(list.map(n => getComputedStyle(n.querySelector('.mm-menu-label') ?? n).fontSize))]), ['13px'], 'one text size in More');
    await escape(page);
    await context.close();
  },
  async 'paste makes no link; cut and paste and a drag keep it'(browser) {
    const { context, page, server } = await openPage(browser, { data: map([topic('a', 'Linked', { task: ref(2) }), topic('b', 'Target'), topic('c', 'Third')]) });
    const count = () => page.locator('.mm-canvas .me-tpc').count();
    const linked = () => page.evaluate(() => [...document.querySelectorAll('.mm-canvas .me-tpc[data-task]')].map(el => `${el.nodeObj.parent.id}:${el.nodeObj.topic}`));
    const pick = async id => { await node(page, id).click({ position: { x: 8, y: 8 } }); };
    await pick('a');
    await page.keyboard.press(`${MOD}+c`);
    await pick('b');
    await page.keyboard.press(`${MOD}+v`);
    await page.waitForFunction(() => document.querySelectorAll('.mm-canvas .me-tpc').length === 5);
    same(await linked(), ['root:Linked'], 'a pasted copy has no link');
    await pick('a');
    await page.keyboard.press(`${MOD}+x`);
    await page.waitForFunction(() => document.querySelectorAll('.mm-canvas .me-tpc').length === 4);
    await pick('c');
    await page.keyboard.press(`${MOD}+v`);
    await page.waitForFunction(() => document.querySelectorAll('.mm-canvas .me-tpc').length === 5);
    same(await linked(), ['c:Linked'], 'cut and paste is a move');
    await pick('b');
    await page.keyboard.press(`${MOD}+v`);
    await page.waitForFunction(() => document.querySelectorAll('.mm-canvas .me-tpc').length === 6);
    same(await linked(), ['c:Linked'], 'a second paste of the cut is a copy');
    check(await count() === 6, 'six topics');
    // A drag moves the topic with its link.
    const moved = page.locator('.mm-canvas .me-tpc[data-task]');
    await moved.click({ position: { x: 8, y: 8 } });
    await page.waitForTimeout(450); // a press right after a click counts as a double click
    const from = await moved.boundingBox();
    const to = await node(page, 'b').boundingBox();
    await page.mouse.move(from.x + 8, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 20, from.y + 20, { steps: 3 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector('.mm-canvas .me-tpc[data-task]').nodeObj.parent.id === 'b');
    await saved(server, find => (find('b').children || []).some(child => child.task && child.task.id === 2), 'the moved link');
    await context.close();
  },
  async 'open goes to a topic inside a collapsed branch, also on another map'(browser) {
    const deep = map([topic('a', 'Branch', { expanded: false, children: [topic('b', 'Inner', { expanded: false, children: [topic('c', 'Deep topic', { task: ref(2) })] })] }), ...Array.from({ length: 30 }, (_, i) => topic(`x${i}`, `Filler number ${i}`))]);
    const { context, page } = await openPage(browser, { data: deep });
    const centred = () => page.evaluate(() => {
      const el = document.querySelector('.mm-canvas .me-tpc.selected');
      const r = el.getBoundingClientRect();
      const c = document.querySelector('.mm-canvas .map-container').getBoundingClientRect();
      return [el.nodeObj.id, Math.abs((r.left + r.right) / 2 - (c.left + c.right) / 2) < 2, Math.abs((r.top + r.bottom) / 2 - (c.top + c.bottom) / 2) < 2];
    });
    const open = target => page.evaluate(value => window.mmView.open(value), target);
    same(await open({ instance: INSTANCE, map: 'm1', topic: 'c' }), true, 'found');
    same(await centred(), ['c', true, true], 'selected and in the middle');
    same((await marks(page)).c, ['working', 'dot', 'Working'], 'its mark');
    same(await open({ instance: INSTANCE, map: 'm2', topic: 'o1' }), true, 'another map');
    same((await centred())[0], 'o1', 'its topic');
    same(await open({ instance: INSTANCE, map: 'm1', topic: 'nope' }), false, 'no such topic');
    same(await open({ instance: INSTANCE, map: 'nope', topic: 'c' }), false, 'no such map');
    same(await page.locator('.mm-title').inputValue(), 'Plan', 'the open map stays');
    await page.locator('#mm-back').click();
    same(await open({ instance: 'other-engine', map: 'm2', topic: 'o1' }), true, 'from the list, an instance that is not listed');
    await context.close();
  },
  async 'phone: the sheet, a tap on the mark and the dialog'(browser) {
    const { context, page } = await openPage(browser, { touch: true, data: map([topic('a', 'Login page', { task: ref(4) }), topic('b', 'Other')]) });
    const centre = async locator => { const box = await locator.boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
    const at = await centre(node(page, 'a').locator('.mm-task'));
    await page.touchscreen.tap(at.x, at.y);
    await page.locator('.mm-sheet #mm-task-open').waitFor();
    same(await taskItems(page), ['info', 'open', 'session', 'confirm', 'reject', 'unlink'], 'the sheet of the mark');
    check(await page.locator('#input-box').count() === 0, 'nothing is edited');
    await settled(page);
    await escape(page); // a tap above the sheet would also reach what is under it
    const cdp = await context.newCDPSession(page);
    const box = await node(page, 'a').boundingBox();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 8, y: box.y + box.height / 2 }] });
    await page.locator('.mm-sheet #mm-topic-note').waitFor();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await shot(page, 'map-phone.png');
    const rows = await page.locator('.mm-sheet .mm-menu-item').evaluateAll(els => els.map(el => el.getBoundingClientRect().height));
    check(rows.every(h => h >= 44), `touch targets: ${rows}`);
    await page.waitForTimeout(650); // the click of that lift is swallowed for a moment
    await page.locator('#mm-task-unlink').tap();
    await page.waitForFunction(() => !document.querySelector('.mm-task'));
    const second = await node(page, 'b').boundingBox();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: second.x + 8, y: second.y + second.height / 2 }] });
    await page.locator('.mm-sheet #mm-task-link').waitFor();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(650);
    await page.locator('#mm-task-link').tap();
    await page.locator('#mm-task-search').waitFor();
    const fits = await page.locator('.mm-dialog').evaluate(el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth && r.top >= 0 && r.bottom <= window.innerHeight; });
    check(fits, 'the dialog fits the screen');
    await shot(page, 'map-phone-dialog.png');
    await page.locator('.mm-task-pick').first().tap();
    await page.waitForFunction(() => document.querySelector('.me-tpc[data-nodeid="meb"] .mm-task'));
    await context.close();
  },
};

(async () => {
  const browser = await chromium.launch();
  for (const [name, run] of Object.entries(cases)) {
    currentCase = name;
    console.log(name);
    try { await run(browser); } catch (error) { check(false, error.stack.split('\n').slice(0, 12).join('\n')); for (const context of browser.contexts()) await context.close(); }
  }
  await browser.close();
  assert.deepEqual(pageErrors, [], 'page errors');
  assert.deepEqual(failures, [], `${failures.length} failures`);
  console.log('ok');
})();
