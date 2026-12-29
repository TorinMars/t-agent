// The row heights of the four app lists (Clipboard, Memories, Prototypes, Mail) in real Chromium with the engine stubbed by routes. With a pointer
// (1440x900) a row is one 32px line, or at most 44px when its content needs two; in touch input mode (390x844, and 1440x900 with a finger) the rows
// keep their finger sizes ("Dense rows" in the four topic files). SHOTS=<folder> saves screenshots; MEASURE=1 prints the numbers and asserts nothing.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');

const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.SHOTS || '';
const MEASURE = process.env.MEASURE === '1';
const NOW = Date.UTC(2026, 11, 20, 9, 30);
const DAY = 86_400_000;
const many = (count, make) => Array.from({ length: count }, (_, index) => make(index));

const clips = many(30, i => ({
  id: `c${i}`, kind: 'text', truncated: false, mime: 'text/plain', size: 10, created_at: NOW - i * 60_000, updated_at: NOW, deleted: false,
  source: { kind: 'web', id: 'inst-tm1', name: 'TM1' },
  text: i === 1 ? 'A longer note about the plan for the week, with enough words to run past one line of a wide card and be cut at the second one. '.repeat(4) : `copied text ${i}: npm run test:quick`,
}));
const memories = many(30, i => ({
  uid: `m${i}`, at: NOW - i * DAY / 4, kind: i % 2 ? 'event' : 'note', source: 'user',
  text: i === 2 ? 'Remember that the weekly review moved to Friday afternoon and that the notes of every task are read before it starts, not during it. '.repeat(3) : `Remember: note number ${i} about compact rows`,
}));
const prototypes = many(30, i => ({
  id: `p${i}`, title: i === 1 ? 'A prototype with a very long name that does not fit beside its details on a narrow screen' : `Coffee order ${i}`, device: i % 2 ? 'desktop' : 'phone',
  screens: 3, updatedAt: new Date(Date.now() - 4 * 60_000).toISOString(), comments: { open: i % 3 ? 0 : 1 },
  createdBy: i % 4 ? null : { instanceId: 'inst-tm1', taskId: 1, terminalId: 'c1' },
}));
const account = { id: 'ma-1', label: 'Personal', address: 'ann@x.test', color: '#43a047' };
const mail = many(30, i => ({
  id: `ma-1.x.${i}`, account: account.id, accountLabel: account.label, accountColor: account.color, folder: 'INBOX', uid: i, unread: i % 2 === 0, hasAttachments: i % 5 === 0,
  from: { name: `Sender ${i}`, address: `s${i}@x.test` }, to: [{ name: '', address: account.address }], date: new Date(NOW - i * DAY).toISOString(),
  subject: `Quarterly report ${i}`, snippet: 'The numbers for the quarter are attached. Please read them before the meeting.',
}));

async function open(browser, viewport) {
  const context = await browser.newContext(viewport);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() { this.readyState = 3; } };
    window.WebSocket.OPEN = 1;
    window.EventSource = class extends EventTarget { constructor(url) { super(); this.url = url; } close() {} };
  });
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) {
      const file = path.join(root, 'public', p);
      if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(file) });
    }
    if (p === '/api/apps') {
      const apps = [['clipboard', 'Shared clipboard', 'copy'], ['memories', 'Memories', 'fileMd'], ['protos', 'Prototypes', 'prototypes'], ['mail', 'Mail', 'mail']]
        .map(([id, title, icon]) => ({ id, title, summary: 'x', icon, kind: 'app', platforms: ['web'], default: 'off', on: true, can_disable: true, pinnable: true, pinned: false }));
      return json({ platform: 'web', apps, pins: { order: [], bar: null, rail: [], max_bar: 1, max_rail: 3 } });
    }
    if (p === '/api/clipboard/changes') { await new Promise(resolve => setTimeout(resolve, 3000)); return json({ seq: 1, entries: [] }).catch(() => {}); }
    if (p === '/api/clipboard/devices') return json({ devices: [] });
    if (p === '/api/clipboard') return json({ entries: clips, more: false, seq: 1, device: { state: 'running', share: true, error: '' }, enabled: true, limits: {} });
    if (p === '/api/memories') return json(url.searchParams.get('kind') === 'digest' ? { items: [] } : { items: memories, has_more: false, digest_on: false });
    if (p === '/api/prototypes/sessions') return json({ sessions: [{ target: 'x', instance_id: 'inst-tm1', task_id: 1, terminal_id: 'c1', task_title: 'Alpha', title: 'Claude 1', engine: 'TM1' }] });
    if (p === '/api/prototypes') return json({ prototypes, where: { local: false } });
    if (p === '/api/mail/status') return json({ enabled: true, accounts: [account, { ...account, id: 'ma-2', label: 'Work' }], where: { local: true } });
    if (p === '/api/mail/messages') return json({ messages: mail, nextCursor: null, errors: [] });
    if (p.startsWith('/api/mail/messages/')) return json({ ...mail[0], cc: [], text: 'Hello', html: null, remoteImages: 0, truncated: false, attachments: [] });
    if (p === '/api/remote-servers') return json([]);
    if (p === '/api/tasks') return json([{ id: 1, title: 'Alpha', status: 'doing' }]);
    if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (p === '/api/system/version') return json({ instance_id: 'inst-tm1', app_version: '1.0.0' });
    if (p.endsWith('/terminal-activity') || p.endsWith('/terminal-subagents')) return json({});
    if (/\/terminals$/.test(p)) return json([]);
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().sources.length > 0, null, { timeout: 15000 });
  return { context, page, errors };
}

const LISTS = [
  { name: 'clipboard', action: 'openClipboard', row: '.h5-clip-entry', actions: '.h5-clip-pin, .h5-clip-copy, .h5-clip-delete', search: '#h5-clip-search' },
  { name: 'memories', action: 'openMemories', row: '.h5-memory', actions: '.h5-memory-edit-button, .h5-memory-delete', search: '#h5-memories-search' },
  { name: 'prototypes', action: 'openPrototypes', row: '.h5-proto-row', actions: '', search: '' },
  { name: 'mail', action: 'openMail', row: '.h5-mail-row', actions: '', search: '#h5-mail-search' },
];

// Row heights, the rows wholly inside the window, the distance from the window's top to the first row, the row buttons and the search field.
const measure = (page, list) => page.evaluate(({ row, actions, search }) => {
  const rows = [...document.querySelectorAll(row)].map(node => node.getBoundingClientRect());
  const heights = rows.map(box => Math.round(box.height * 10) / 10);
  const button = actions ? document.querySelector(actions) : null;
  const field = search ? document.querySelector(search) : null;
  const sorted = [...heights].sort((a, b) => a - b);
  const shown = rows.filter(box => box.top >= 0 && box.bottom <= window.innerHeight).length;
  return {
    input: document.documentElement.dataset.input, min: sorted[0], usual: sorted[Math.floor(sorted.length / 2)], max: sorted[sorted.length - 1], shown,
    firstTop: Math.round(rows[0].top), rowWidth: Math.round(rows[0].width),
    button: button ? [Math.round(button.getBoundingClientRect().width), Math.round(button.getBoundingClientRect().height)] : null,
    search: field ? Math.round(field.closest('.MuiOutlinedInput-root').getBoundingClientRect().height) : null,
    overflow: Math.max(0, ...[...document.querySelectorAll(row)].map(node => node.scrollWidth - node.clientWidth)),
  };
}, list);

const MODES = [
  { name: 'pointer', viewport: { viewport: { width: 1440, height: 900 } } },
  { name: 'pointer-narrow', viewport: { viewport: { width: 390, height: 844 } } },
  { name: 'touch-phone', viewport: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } },
  { name: 'touch-wide', viewport: { viewport: { width: 1440, height: 900 }, hasTouch: true, isMobile: true } },
];

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  const results = {};
  try {
    for (const mode of MODES) {
      for (const list of LISTS) {
        const { context, page, errors } = await open(browser, mode.viewport);
        await page.evaluate(action => window.H5UI.actions[action](), list.action);
        await page.locator(list.row).first().waitFor();
        await page.waitForTimeout(700); // the panel's fade in
        const found = await measure(page, list);
        results[`${mode.name} ${list.name}`] = found;
        if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${mode.name}-${list.name}.png`) }); }
        if (!MEASURE) {
          assert.deepEqual(errors, [], `${mode.name} ${list.name}`);
          assert.equal(found.input, mode.name.startsWith('pointer') ? 'pointer' : 'touch');
          const what = `${mode.name} ${list.name} ${JSON.stringify(found)}`;
          if (mode.name.startsWith('pointer')) {
            const twoLines = list.name !== 'prototypes';
            assert.ok(found.max <= (list.name === 'mail' ? 48.5 : twoLines ? 44.5 : 32.5), what); // a divider is part of a row; a mail row is 48px
            // A short text is one line where the row is wide; a narrow window wraps it onto the second one.
            if (list.name !== 'mail' && mode.name === 'pointer') assert.ok(found.min <= 32.5, what);
            if (found.button) assert.ok(found.button[0] >= 28 && found.button[0] <= 32 && found.button[1] >= 28 && found.button[1] <= 32, what);
            if (found.search) assert.ok(found.search <= 32.5, what);
            assert.ok(found.overflow <= 0, what);
          } else {
            assert.ok(found.min >= (list.name === 'mail' ? 56 : 48), what);
            if (found.button) assert.ok(found.button[1] >= 43.5, what);
            if (found.search) assert.ok(found.search >= 39.5, what);
          }
        }
        await context.close();
      }
    }
    if (MEASURE) console.log(JSON.stringify(results, null, 1));
    else console.log('test-h5-dense-lists-browser: ok');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
