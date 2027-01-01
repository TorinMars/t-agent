// Opening a Claude chat that has news ("Loading and the stream" and "Coming back to a session" in docs/design/claude-chat-page.md), in real headless
// Chromium against the stand-in engine of test-support/claude-chat-fixtures.js (slow chunks, slow answers; Claude is never started), at phone and
// computer size. It counts, per animation frame and with a MutationObserver, how often the visible text of the conversation changes after its first
// paint, and sums the layout shifts inside it: a conversation that is kept, one opened for the first time, one that was hidden and a slow line each
// change at most once. It also checks the divider "New messages" with its pill and the "Updating…" capsule. SCREENSHOTS=<dir> saves pictures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const express = require('express');
const { settled, markSessionView } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chat-open-'));
const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const REPORT_ONLY = process.env.MEASURE_ONLY === '1';
const CWD = '/home/t/tasks/self';
const WAIT = { timeout: 15000 };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

let ids = 0;
const uid = () => `10000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;
// One turn: the question, a call and its result, an answer. `add` puts it into the transcript and, when `live`, into the event log as the host does:
// the message, deltas of the answer, the finished blocks.
function turn(chat, n, at, { live = false, deltas = 9 } = {}) {
  const entry = (uuid, type, message) => ({ uuid, type, message, parent_tool_use_id: null, timestamp: new Date(at).toISOString() });
  const question = uid();
  const call = `toolu_${ids}`;
  const callUuid = uid();
  const resultUuid = uid();
  const answerUuid = uid();
  const answer = `Turn ${n}: the part was built.\n\nA sentence that is long enough to wrap on a phone, about part ${n} of the page and its checks.\n\n\`\`\`js\nconst value${n} = compute(${n});\n\`\`\``;
  const use = { id: `msg_c${n}`, role: 'assistant', content: [fx.toolUse(call, 'Bash', { command: 'npm run build' })] };
  const result = { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content: 'built' }] };
  const message = { id: `msg_a${n}`, role: 'assistant', content: [fx.text(answer)] };
  chat.history.push(entry(question, 'user', { role: 'user', content: `Question ${n}: how is part ${n} built?` }), entry(callUuid, 'assistant', use), entry(resultUuid, 'user', result), entry(answerUuid, 'assistant', message));
  if (!live) return;
  const push = event => chat.push({ at, ...event });
  push({ type: 'user', id: question, text: `Question ${n}: how is part ${n} built?`, images: 0, source: 'page' });
  push({ type: 'sdk', message: { type: 'assistant', uuid: callUuid, parent_tool_use_id: null, message: use } });
  push({ type: 'sdk', message: { type: 'user', uuid: resultUuid, parent_tool_use_id: null, message: result } });
  const size = Math.ceil(answer.length / deltas);
  for (let i = 0; i < deltas; i += 1) push({ type: 'delta', message_id: message.id, index: 0, kind: 'text', text: answer.slice(i * size, (i + 1) * size) });
  push({ type: 'sdk', message: { type: 'assistant', uuid: answerUuid, parent_tool_use_id: null, message } });
}

function createChat(name) {
  const chat = fx.createChatStub({ history: [], info: { ...fx.INFO, cwd: CWD, session_id: name }, pageSize: 50 });
  chat.replay = true;
  chat.fillSize = 200;
  chat.name = name;
  return chat;
}

function createEngine() {
  const chats = { t1: createChat('sess-1'), t2: createChat('sess-2') };
  const app = express();
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  app.get('/auth/me', (req, res) => res.json({ effective_work_dir: '/home/t/tasks' }));
  app.get('/api/remote-servers', (req, res) => res.json([]));
  app.get('/api/task-groups', (req, res) => res.json([{ key: 'doing', name: 'Doing', sort_order: 1 }]));
  app.get('/api/tasks', (req, res) => res.json([{ id: 1, title: 'SELF-TAGENT', status: 'doing', work_dir: CWD }]));
  app.get('/api/system/version', (req, res) => res.json({ app_version: '0.0.0', boot_id: 'b1' }));
  app.all('/api/system/*', (req, res) => res.json({ status: 'current', is_update_admin: false }));
  app.get('/api/tasks/1/terminals', (req, res) => res.json([
    { terminal_id: 't1', title: 'Chat one', agent: 'claude', ui: 'chat', session_id: 'sess-1', work_dir: CWD },
    { terminal_id: 't2', title: 'Chat two', agent: 'claude', ui: 'chat', session_id: 'sess-2', work_dir: CWD },
  ]));
  // A read that fails, as on a line that drops.
  app.use((req, res, next) => (Object.entries(chats).some(([id, chat]) => chat.fail && req.path.startsWith(`/api/tasks/1/terminals/${id}/chat`)) && req.method === 'GET' ? res.status(503).json({ error: 'DOWN' }) : next()));
  app.post('/api/tasks/1/terminal/ack', (req, res) => res.json({ success: true }));
  for (const [id, chat] of Object.entries(chats)) chat.mount(app, `/api/tasks/1/terminals/${id}/chat`, express);
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  return { app, chats };
}

// Installed before the page's scripts: what the conversation shows, frame by frame, and the layout shifts inside it. `start()` forgets what was
// there: the next text that differs from the last one seen is a change. An empty view and the waiting bars are not text.
const PROBE = () => {
  const probe = window.__open = { changes: 0, mutations: 0, shift: 0, last: null, texts: [] };
  const read = () => {
    const box = document.querySelector('.h5-chat-scroll');
    if (!box) return null;
    const view = box.getBoundingClientRect();
    if (!view.height) return null;
    const rows = [];
    for (const node of box.querySelectorAll('[data-key]')) {
      const rect = node.getBoundingClientRect();
      if (rect.bottom > view.top && rect.top < view.bottom) rows.push(node.textContent);
    }
    return rows.length ? rows.join('\u0001') : null;
  };
  const tick = () => {
    const text = read();
    if (text !== null && text !== probe.last) { if (probe.last !== null) probe.changes += 1; probe.last = text; probe.texts.push(text.slice(-80)); }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  new MutationObserver(records => {
    if (records.some(record => (record.target.nodeType === 1 ? record.target : record.target.parentElement)?.closest?.('.h5-chat-scroll [data-key], .h5-chat-scroll'))) probe.mutations += 1;
  }).observe(document, { subtree: true, childList: true, characterData: true });
  if (window.PerformanceObserver) {
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        const inside = (entry.sources || []).some(source => source.node && (source.node.nodeType === 1 ? source.node : source.node.parentElement)?.closest?.('.h5-chat-scroll'));
        if (inside) probe.shift += entry.value;
      }
    }).observe({ type: 'layout-shift', buffered: false });
  }
  probe.start = () => { probe.changes = 0; probe.mutations = 0; probe.shift = 0; probe.texts = []; };
};

const SIZES = {
  computer: { viewport: { width: 1440, height: 900 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
};

async function openPage(browser, base, size) {
  const context = await browser.newContext({ ...SIZES[size], ...(SHOTS ? { deviceScaleFactor: size === 'phone' ? 3 : 2 } : {}) });
  await context.addInitScript(markSessionView);
  await context.addInitScript(PROBE);
  // The page can be hidden and shown like a phone's app in the background.
  await context.addInitScript(() => {
    let state = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    window.__visible = value => { state = value ? 'visible' : 'hidden'; document.dispatchEvent(new Event('visibilitychange')); };
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}/h5`);
  return { context, page, errors, wide: size === 'computer' };
}

async function openSession(t, id) {
  const { page, wide } = t;
  const tap = locator => (wide ? locator.click() : locator.tap());
  await settled(page);
  if (!wide && !(await page.locator('#h5-tasks').isVisible())) await tap(page.locator('#h5-open-tasks'));
  const row = page.locator(`#h5-tasks .h5-terminal-row[data-session="${id}"] .h5-terminal-main`);
  const task = page.locator('#h5-tasks .h5-task-title:text-is("SELF-TAGENT")');
  await task.waitFor(WAIT);
  await settled(page);
  if (!(await row.isVisible())) await tap(task);
  await row.waitFor(WAIT);
  await tap(row);
  // A phone's drawer closes: the next step must not meet it on its way out.
  if (!wide) await page.locator('#h5-tasks').waitFor({ state: 'hidden', ...WAIT });
}
const answers = page => page.locator('#h5-terminal .h5-chat-answer').first();
const numbers = page => page.evaluate(() => ({ changes: window.__open.changes, shift: Math.round(window.__open.shift * 1000) / 1000, mutations: window.__open.mutations }));
const start = page => page.evaluate(() => window.__open.start());
const shown = (page, text) => page.locator('.h5-chat-scroll', { hasText: text }).waitFor(WAIT);
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name) }); };
const atEnd = page => page.evaluate(() => { const box = document.querySelector('.h5-chat-scroll'); return box.scrollHeight - box.scrollTop - box.clientHeight; });

// The engine as at the start of a scenario: `turns` in the transcript, no events.
function reset(engine, turns, at = Date.now() - 7200000) {
  for (const chat of Object.values(engine.chats)) {
    Object.assign(chat, { history: [], events: [], seq: 0, delay: 0, chunk: null, caughtUp: false, seenAt: null });
    chat.calls.length = 0;
    for (let n = 1; n <= turns; n += 1) turn(chat, n, at + n * 1000);
  }
}
// `count` turns while nobody looks (15 events each with 9 deltas).
function news(chat, count, at = Date.now() - 60000) {
  for (let n = 1; n <= count; n += 1) turn(chat, 100 + n, at + n * 10, { live: true });
}

const SCENARIOS = {
  // The first visit of a conversation on a slow line.
  async first(t, engine) {
    const { page } = t;
    await answers(page).waitFor({ state: 'attached', ...WAIT }).catch(() => {});
    engine.chats.t2.delay = 500;
    engine.chats.t2.chunk = { size: 40, delay: 40 };
    await start(page);
    await page.evaluate(() => { window.__open.last = null; });
    await openSession(t, 't2');
    await shown(page, 'Turn 6');
    await sleep(2500);
    return numbers(page);
  },
  // Kept, and 1500 events came while it was not shown.
  async kept(t, engine) {
    const { page } = t;
    const chat = engine.chats.t1;
    await openSession(t, 't2');
    await shown(page, 'Turn 6');
    news(chat, 100);
    chat.chunk = { size: 40, delay: 40 };
    chat.delay = 700;
    chat.caughtUp = true;
    await openSession(t, 't1');
    await shown(page, 'Turn ');
    await start(page);
    if (SHOTS && !t.wide) { await sleep(500); await shot(page, 'phone-updating.png'); }
    await shown(page, 'Turn 200');
    await sleep(2500);
    const out = await numbers(page);
    assert.ok((await atEnd(page)) <= 2, 'at the newest message');
    return out;
  },
  // Kept, few events missed, an older engine (no `caught-up`).
  async keptFew(t, engine) {
    const { page } = t;
    const chat = engine.chats.t1;
    await openSession(t, 't2');
    await shown(page, 'Turn 6');
    news(chat, 10);
    chat.chunk = { size: 5, delay: 40 };
    await openSession(t, 't1');
    await shown(page, 'Turn ');
    await start(page);
    await shown(page, 'Turn 110');
    await sleep(2500);
    return numbers(page);
  },
  // Hidden (a phone's app in the background), 1500 events, shown again.
  async hidden(t, engine) {
    const { page } = t;
    const chat = engine.chats.t1;
    await page.evaluate(() => window.__visible(false));
    await sleep(3500);
    news(chat, 100);
    chat.chunk = { size: 40, delay: 40 };
    await start(page);
    await page.evaluate(() => window.__visible(true));
    await shown(page, 'Turn 200');
    await sleep(2500);
    const out = await numbers(page);
    assert.ok((await atEnd(page)) <= 2, 'at the newest message');
    return out;
  },
  // Back after a long hiding: a new visit, whose divider and pill come with the missed messages; sooner, the visit's own stay.
  async away(t, engine) {
    const { page } = t;
    const chat = engine.chats.t1;
    const skip = ms => page.evaluate(by => { const real = window.__realNow || (window.__realNow = Date.now.bind(Date)); window.__skip = (window.__skip || 0) + by; Date.now = () => real() + window.__skip; }, ms);
    const pill = page.locator('.h5-chat-new');
    await page.evaluate(() => window.__visible(false));
    chat.seenAt = Date.now() - 1000;
    news(chat, 10, Date.now());
    await skip(61000);
    chat.chunk = { size: 5, delay: 40 };
    await start(page);
    await page.evaluate(() => window.__visible(true));
    await pill.waitFor(WAIT);
    await shown(page, 'Turn 110');
    await sleep(1000);
    assert.equal(await pill.innerText(), '20 new messages');
    assert.equal(await page.locator('.h5-chat-new-since').innerText(), 'New messages \u00b7 20');
    const out = await numbers(page);
    // Hidden only for a moment: the same divider, though more came.
    await page.evaluate(() => window.__visible(false));
    turn(chat, 200, Date.now(), { live: true });
    await skip(30000);
    await page.evaluate(() => window.__visible(true));
    await shown(page, 'Turn 200');
    assert.equal(await page.locator('.h5-chat-new-since').innerText(), 'New messages \u00b7 20');
    assert.equal(await pill.innerText(), '20 new messages');
    return out;
  },
  // Read further up, the page hidden: the same row stays.
  async hiddenUp(t, engine) {
    const { page } = t;
    const chat = engine.chats.t1;
    await page.evaluate(() => { document.querySelector('.h5-chat-scroll').scrollTop = 200; });
    await sleep(600);
    await page.evaluate(() => window.__visible(false));
    await sleep(3500);
    news(chat, 100);
    chat.chunk = { size: 40, delay: 40 };
    const where = () => page.evaluate(() => {
      const box = document.querySelector('.h5-chat-scroll');
      const top = box.getBoundingClientRect().top;
      const row = [...box.querySelectorAll('[data-key]')].find(node => node.getBoundingClientRect().bottom > top);
      return { key: row.dataset.key, at: Math.round(row.getBoundingClientRect().top - top) };
    });
    const before = await where();
    await start(page);
    await page.evaluate(() => window.__visible(true));
    await sleep(4500);
    const after = await where();
    assert.deepEqual(after, before, 'the row the person looked at stays');
    return numbers(page);
  },
};

// ── What is new, and the states of a kept conversation ──
async function extras(browser, base, engine, size) {
  reset(engine, 6);
  const t = await openPage(browser, base, size);
  const { page, wide } = t;
  const tap = locator => (wide ? locator.click() : locator.tap());
  const chat = engine.chats.t2;
  try {
    await openSession(t, 't1');
    await shown(page, 'Turn 6');
    // Twenty turns since any page showed the other session.
    chat.seenAt = Date.now() - 120000;
    news(chat, 20);
    await openSession(t, 't2');
    await shown(page, 'Turn 120');
    const pill = page.locator('.h5-chat-new');
    await pill.waitFor(WAIT);
    assert.equal(await pill.innerText(), '40 new messages');
    assert.equal(await page.locator('.h5-chat-new-since').innerText(), 'New messages \u00b7 40');
    await settled(page);
    await shot(page, `${size}-new-pill.png`);
    // A message that arrives now changes neither.
    turn(chat, 121, Date.now(), { live: true });
    await shown(page, 'Turn 121');
    assert.equal(await pill.innerText(), '40 new messages');
    await tap(pill);
    await pill.waitFor({ state: 'detached', ...WAIT });
    await page.waitForFunction(() => {
      const box = document.querySelector('.h5-chat-scroll');
      const top = document.querySelector('.h5-chat-new-since').getBoundingClientRect().top - box.getBoundingClientRect().top;
      return top >= -2 && top < 60;
    }, null, WAIT);
    await shot(page, `${size}-divider.png`);
    // Far enough back that the divider is in an older page: the pill says "+", and its tap reads the page.
    await openSession(t, 't1');
    await shown(page, 'Turn 6');
    Object.assign(engine.chats.t1, { seenAt: Date.now() - 3600000 });
    news(engine.chats.t1, 150);
    await page.reload();
    await openSession(t, 't1');
    await shown(page, 'Turn 250');
    await pill.waitFor(WAIT);
    assert.match(await pill.innerText(), /^\d+\+ new messages$/);
    assert.equal(await page.locator('.h5-chat-new-since').count(), 0, 'no divider before its page is read');
    await tap(pill);
    await page.locator('.h5-chat-new-since').waitFor(WAIT);
    await pill.waitFor({ state: 'detached', ...WAIT });
    // The read of a kept conversation fails: the text stays, and it says so.
    await openSession(t, 't2');
    await shown(page, 'Turn 121');
    engine.chats.t1.fail = true;
    await openSession(t, 't1');
    const stale = page.locator('.h5-chat-stale');
    await stale.waitFor(WAIT);
    await shown(page, 'Turn 250');
    await shot(page, `${size}-not-up-to-date.png`);
    engine.chats.t1.fail = false;
    // Retry takes the capsule away at once, but "Reconnecting…" stays until the new stream is open, and on a computer the list grows by a row when
    // that line goes. The next step counts changes, so this one ends only when both are done and a frame has shown the page as it then is.
    const back = page.waitForResponse(res => res.url().includes('/terminals/t1/chat/events') && res.ok(), WAIT);
    await tap(stale.locator('.h5-chat-refresh'));
    await back;
    await stale.waitFor({ state: 'detached', ...WAIT });
    await page.locator('.h5-chat-status', { hasText: 'Reconnecting' }).waitFor({ state: 'detached', ...WAIT });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    // A reset: the old rows stay until the new conversation is there.
    engine.chats.t1.delay = 800;
    await page.evaluate(() => { window.__open.start(); });
    Object.assign(engine.chats.t1, { history: [] });
    turn(engine.chats.t1, 500, Date.now());
    engine.chats.t1.reset();
    await sleep(500);
    await shown(page, 'Turn 250');
    await shown(page, 'Turn 500');
    await sleep(500);
    assert.equal((await numbers(page)).changes, 1, 'a reset replaces the conversation in one change');
    assert.deepEqual(t.errors, []);
  } catch (error) {
    await shot(page, `failed-${size}-extras.png`);
    throw error;
  } finally {
    await t.context.close();
    for (const each of Object.values(engine.chats)) { each.fail = false; for (const res of each.streams) res.end(); each.streams.clear(); }
  }
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const engine = createEngine();
  const server = engine.app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser = null;
  const report = {};
  const failures = [];
  try {
    browser = await chromium.launch();
    for (const size of Object.keys(SIZES)) {
      report[size] = {};
      for (const [name, scenario] of Object.entries(SCENARIOS)) {
        reset(engine, 6);
        const t = await openPage(browser, base, size);
        try {
          await openSession(t, 't1');
          await shown(t.page, 'Turn 6');
          await sleep(800);
          const found = report[size][name] = await scenario(t, engine);
          if (found.changes > 1) failures.push(`${size} ${name}: the text changed ${found.changes} times`);
          if (found.shift > 0.02) failures.push(`${size} ${name}: layout shift ${found.shift}`);
          if (t.errors.length) failures.push(`${size} ${name}: ${t.errors}`);
        } catch (error) {
          report[size][name] = { error: error.message.split('\n')[0] };
          failures.push(`${size} ${name}: ${error.message.split('\n')[0]}`);
          await shot(t.page, `failed-${size}-${name}.png`);
        } finally {
          await t.context.close();
          for (const chat of Object.values(engine.chats)) { for (const res of chat.streams) res.end(); chat.streams.clear(); }
        }
      }
    }
    console.log(JSON.stringify(report));
    for (const size of Object.keys(SIZES)) {
      try { await extras(browser, base, engine, size); } catch (error) { failures.push(`${size} extras: ${error.message.split('\n').slice(0, 6).join(' ')}`); }
    }
    if (!REPORT_ONLY) assert.deepEqual(failures, []);
    console.log('ok claude chat opening');
  } finally {
    if (browser) await browser.close();
    server.closeAllConnections();
    server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
