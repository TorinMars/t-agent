// How the transcript of a Claude chat scrolls ("Windowing" in docs/design/claude-chat-page.md), in real headless Chromium against the stand-in engine of
// test-support/claude-chat-fixtures.js, with a long conversation of rows of very different heights: long Markdown answers with code and tables, tool
// calls opened and closed, sub-agents, thinking lines, streamed deltas at a real pace. It scrolls like a person (the wheel on a computer, touch gestures
// with their fling at phone size) and measures, frame by frame, where a row is on the screen. It prints the numbers and fails when the view moves by
// itself: a row that moves without input, a scroll position written while a gesture runs, a jump or a turn back in a fling, a blank area, a view that
// does not stay at the end (or does not stay put, scrolled up) while an answer streams, or that moves when older history arrives.
// SCREENSHOTS=<dir> saves pictures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const express = require('express');
const { settled } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chat-scroll-'));
const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const CWD = '/home/t/tasks/self';
const WAIT = { timeout: 15000 };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// 90 turns of a question, thinking, four tool calls, a sub-agent now and then and a long answer: about 400 rows, from 24px to several hundred.
function longHistory() {
  let n = 0;
  const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  const entry = (type, message, parent = null) => ({ uuid: id(), type, message, parent_tool_use_id: parent, timestamp: new Date(1700000000000 + n * 1000).toISOString() });
  const assistant = (mid, content, parent) => entry('assistant', { id: mid, role: 'assistant', content }, parent);
  const result = (tool, text, parent) => entry('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: text }] }, parent);
  const code = lines => ['```js', ...Array.from({ length: lines }, (_, i) => `const value${i} = compute(${i}); // line ${i + 1} of the block`), '```'].join('\n');
  const table = rows => ['| File | Size | What it does |', '| --- | --- | --- |', ...Array.from({ length: rows }, (_, i) => `| scripts/file-${i}.js | ${i * 3} KB | builds part ${i} of the page and checks it |`)].join('\n');
  const answer = turn => [
    `Turn ${turn}: the result.`,
    turn % 3 === 0 ? code(22) : turn % 3 === 1 ? table(12) : Array.from({ length: 8 }, (_, i) => `Paragraph ${i + 1}: a sentence that is long enough to wrap on a phone and on a computer, about the build of the page.`).join('\n\n'),
    turn % 4 === 0 ? code(6) : '- one\n- two\n- three',
  ].join('\n\n');
  const list = [];
  for (let turn = 1; turn <= 90; turn += 1) {
    list.push(entry('user', { role: 'user', content: turn % 5 ? `Question ${turn}: how is part ${turn} built?` : `Question ${turn}:\n${'a longer description of the problem, line by line\n'.repeat(9)}` }));
    list.push(assistant(`m_t${turn}`, [{ type: 'thinking', thinking: `Think about part ${turn}. `.repeat(20) }]));
    list.push(assistant(`m_a${turn}`, [fx.text(`I will look at part ${turn}.`)]));
    list.push(assistant(`m_r${turn}`, [fx.toolUse(`read${turn}`, 'Read', { file_path: `${CWD}/scripts/part-${turn}.js` })]), result(`read${turn}`, Array.from({ length: 40 }, (_, i) => `${i + 1}\tline ${i + 1}`).join('\n')));
    list.push(assistant(`m_b${turn}`, [fx.toolUse(`bash${turn}`, 'Bash', { command: 'npm run build' })]), result(`bash${turn}`, 'built\n'.repeat(30)));
    if (turn % 4 === 0) {
      list.push(assistant(`m_s${turn}`, [fx.toolUse(`task${turn}`, 'Task', { description: `Check part ${turn}`, subagent_type: 'general-purpose', prompt: 'Check it.' })]));
      list.push(assistant(`m_sc${turn}`, [fx.text('The sub-agent looks.')], `task${turn}`), result(`task${turn}`, 'Nothing is wrong.'));
    }
    list.push(assistant(`m_end${turn}`, [fx.text(answer(turn))]));
  }
  return list;
}

function createEngine() {
  const chat = fx.createChatStub({ history: longHistory(), info: { ...fx.INFO, cwd: CWD }, pageSize: 250 });
  const app = express();
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  app.get('/auth/me', (req, res) => res.json({ effective_work_dir: '/home/t/tasks' }));
  app.get('/api/remote-servers', (req, res) => res.json([]));
  app.get('/api/task-groups', (req, res) => res.json([{ key: 'doing', name: 'Doing', sort_order: 1 }]));
  app.get('/api/tasks', (req, res) => res.json([{ id: 1, title: 'SELF-TAGENT', status: 'doing', work_dir: CWD }]));
  app.get('/api/system/version', (req, res) => res.json({ app_version: '0.0.0', boot_id: 'b1' }));
  app.all('/api/system/*', (req, res) => res.json({ status: 'current', is_update_admin: false }));
  app.get('/api/tasks/1/terminals', (req, res) => res.json([{ terminal_id: 't1', title: 'Chat one', agent: 'claude', ui: 'chat', session_id: 'sess-1', work_dir: CWD }]));
  app.post('/api/tasks/1/terminal/ack', (req, res) => res.json({ success: true }));
  chat.mount(app, '/api/tasks/1/terminals/t1/chat', express);
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  return { app, chat };
}

// Every frame: where the rows are, the scroll position and the uncovered part of the view. `writes`: scroll positions set by the page's own script.
const PROBE = () => {
  const box = document.querySelector('.h5-chat-scroll');
  const proto = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  const probe = window.__probe = { frames: [], writes: [], on: false };
  Object.defineProperty(box, 'scrollTop', {
    configurable: true,
    get() { return proto.get.call(this); },
    set(value) { const was = proto.get.call(this); proto.set.call(this, value); const moved = proto.get.call(this) - was; if (probe.on && Math.abs(moved) > 1) probe.writes.push(moved); },
  });
  probe.read = () => {
    const view = box.getBoundingClientRect();
    const rows = new Map();
    let covered = 0;
    let lowest = view.top;
    for (const node of box.querySelectorAll('[data-key]')) {
      const rect = node.getBoundingClientRect();
      const inside = Math.min(rect.bottom, view.bottom) - Math.max(rect.top, view.top);
      if (inside <= 0) continue;
      covered += inside;
      lowest = Math.max(lowest, rect.bottom);
      rows.set(node.dataset.key, rect.top - view.top);
    }
    // At the end, the room the list keeps there for the suggestion line is empty on purpose.
    const last = [...box.querySelectorAll('[data-key]')].at(-1);
    const room = last && last.getBoundingClientRect().top < view.bottom ? parseFloat(getComputedStyle(last.parentElement).getPropertyValue('--h5-chat-end')) || 0 : 0;
    const wanted = Math.min(view.height - 16, box.scrollHeight - 16) - room;
    return { rows, top: proto.get.call(box), height: box.scrollHeight, view: box.clientHeight, blank: Math.max(0, wanted - covered) };
  };
  probe.start = () => {
    probe.frames = []; probe.writes = []; probe.on = true;
    const tick = () => { if (!probe.on) return; probe.frames.push({ ...probe.read(), at: performance.now() }); requestAnimationFrame(tick); };
    tick();
  };
  // -> the movement on screen between frames (by a row both frames have), and the other numbers.
  probe.stop = () => {
    probe.on = false;
    const moves = [];
    let lost = 0;
    for (let i = 1; i < probe.frames.length; i += 1) {
      const a = probe.frames[i - 1];
      const b = probe.frames[i];
      const key = [...a.rows.keys()].find(k => b.rows.has(k));
      if (key === undefined) { lost += 1; moves.push(0); } else moves.push(b.rows.get(key) - a.rows.get(key));
    }
    const times = probe.frames.slice(1).map((frame, i) => frame.at - probe.frames[i].at).sort((x, y) => x - y);
    return {
      moves, lost, writes: probe.writes, blank: Math.max(0, ...probe.frames.map(frame => frame.blank)),
      gap: Math.max(0, ...probe.frames.map(frame => frame.height - frame.top - frame.view)),
      thumb: probe.frames.slice(1).reduce((total, frame, i) => total + Math.abs(frame.height - probe.frames[i].height), 0),
      frameP95: times.length ? Math.round(times[Math.floor(times.length * 0.95)]) : 0,
    };
  };
};

const round = value => Math.round(value * 10) / 10;
const sum = list => list.reduce((a, b) => a + b, 0);
const probeStart = page => page.evaluate(() => window.__probe.start());
const probeStop = page => page.evaluate(() => window.__probe.stop());
// The row nearest the middle of the view and where it is. `room`: the row has to be on the screen still after moving down by that much (rows are tall).
const mark = (page, room = 0) => page.evaluate(space => {
  const { rows, view } = window.__probe.read();
  const staying = [...rows].filter(row => row[1] < view - space);
  if (!staying.length) return { key: '', top: 0 };
  const [key, top] = staying.reduce((best, row) => (Math.abs(row[1] - view / 2) < Math.abs(best[1] - view / 2) ? row : best));
  return { key, top };
}, room);
const where = (page, key) => page.evaluate(k => window.__probe.read().rows.get(k) ?? null, key);
const atEnd = page => page.evaluate(() => { const box = document.querySelector('.h5-chat-scroll'); return box.scrollHeight - box.scrollTop - box.clientHeight; });

async function scrolling(browser, engine, base, size, failures, report) {
  const wide = size === 'computer';
  const context = await browser.newContext(wide ? { viewport: { width: 1440, height: 900 } } : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  engine.chat.events = [];
  engine.chat.state = 'idle';
  engine.chat.calls.length = 0;
  await page.goto(`${base}/h5`);
  await page.waitForTimeout(500);
  if (!(await page.locator('#h5-terminal .h5-chat-answer').first().isVisible().catch(() => false))) {
    if (!wide && !(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
    const row = page.locator('#h5-tasks .h5-terminal-row[data-session="t1"] .h5-terminal-main');
    const task = page.locator('#h5-tasks .h5-task-title:text-is("SELF-TAGENT")');
    await task.waitFor(WAIT);
    await settled(page);
    if (!(await row.isVisible())) await (wide ? task.click() : task.tap());
    if (!(await page.locator('#h5-terminal .h5-chat-answer').first().isVisible().catch(() => false))) await (wide ? row.click() : row.tap());
  }
  await page.locator('#h5-terminal .h5-chat-answer').first().waitFor(WAIT);
  await settled(page);
  await page.evaluate(PROBE);
  await sleep(500);
  const found = report[size] = {};
  const fail = (ok, text) => { if (!ok) failures.push(`${size}: ${text}`); };
  const box = await page.locator('.h5-chat-scroll').boundingBox();
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  fail((await atEnd(page)) <= 2, `opened ${await atEnd(page)}px short of the end`);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `scroll-${size}.png`) });
  const session = await context.newCDPSession(page);

  // ── Up through rows that were never drawn ──
  if (wide) {
    await page.mouse.move(middle.x, middle.y);
    const errorsPx = [];
    let blank = 0;
    let thumb = 0;
    for (let i = 0; i < 60; i += 1) {
      const row = await mark(page, 130);
      await probeStart(page);
      await page.mouse.wheel(0, -120);
      await sleep(120);
      const step = await probeStop(page);
      blank = Math.max(blank, step.blank);
      thumb += step.thumb;
      const now = await where(page, row.key);
      errorsPx.push(now === null ? 120 : Math.abs(now - row.top - 120));
    }
    found.wheel = { steps: 60, wrongSteps: errorsPx.filter(e => e > 2).length, worstPx: round(Math.max(...errorsPx)), blankPx: round(blank), heightChangedPx: round(thumb) };
    fail(found.wheel.wrongSteps === 0, `wheel: ${found.wheel.wrongSteps} of 60 steps moved the marked row wrongly, the worst by ${found.wheel.worstPx}px`);
    fail(blank <= 4, `wheel: a blank area of ${blank}px`);
  } else {
    const flings = [];
    for (let i = 0; i < 6; i += 1) {
      await probeStart(page);
      await session.send('Input.synthesizeScrollGesture', { x: Math.round(middle.x), y: Math.round(middle.y - 150), yDistance: 320, speed: i % 2 ? 2500 : 900, gestureSourceType: 'touch', preventFling: false });
      await sleep(900);
      const run = await probeStop(page);
      // Content moves down on screen: a frame that moves it up, or one far from both its neighbours, is a jump.
      const back = run.moves.filter(move => move < -2).length;
      const spikes = run.moves.filter((move, k) => Math.abs(move - (run.moves[k - 1] || 0)) > 150 && Math.abs(move - (run.moves[k + 1] || 0)) > 150).length;
      flings.push({ moved: Math.round(sum(run.moves)), back, spikes, writes: run.writes.length, blank: run.blank, lost: run.lost, thumb: run.thumb });
    }
    found.fling = {
      moved: flings.map(f => f.moved), framesBack: sum(flings.map(f => f.back)), jumps: sum(flings.map(f => f.spikes)),
      positionWrites: sum(flings.map(f => f.writes)), blankPx: round(Math.max(...flings.map(f => f.blank))), framesWithNoCommonRow: sum(flings.map(f => f.lost)), heightChangedPx: round(sum(flings.map(f => f.thumb))),
    };
    fail(found.fling.framesBack === 0 && found.fling.jumps === 0, `fling: ${found.fling.framesBack} frames went back, ${found.fling.jumps} jumps`);
    fail(found.fling.positionWrites === 0, `fling: the page wrote the scroll position ${found.fling.positionWrites} times during a gesture`);
    fail(found.fling.moved.every(px => px >= 300), `fling: a gesture of 320px moved the content ${found.fling.moved}`);
    fail(found.fling.blankPx <= 4, `fling: a blank area of ${found.fling.blankPx}px`);
  }

  // ── Scrolled up, an answer streams: nothing moves. At the end: it stays at the end. ──
  const stream = async (name, message) => {
    engine.chat.setState('running');
    let text = '';
    for (let i = 0; i < 60; i += 1) {
      const chunk = i % 12 === 6 ? '\n\n```js\nconst a = 1;\nconst b = 2;\n```\n\n' : i % 8 === 7 ? '\n\n' : `word ${i} of the streamed ${name} answer, `;
      text += chunk;
      engine.chat.push({ type: 'delta', message_id: message, index: 0, kind: 'text', text: chunk });
      await sleep(40);
    }
    engine.chat.push({ type: 'sdk', message: fx.assistant(message, [fx.text(text)]) });
    engine.chat.setState('idle');
    await sleep(400);
  };
  const marked = await mark(page);
  await probeStart(page);
  await stream('first', `live1-${size}`);
  let run = await probeStop(page);
  found.streamScrolledUp = { movedPx: round(sum(run.moves.map(Math.abs))), blankPx: round(run.blank) };
  fail(found.streamScrolledUp.movedPx <= 2, `streaming, scrolled up: the view moved ${found.streamScrolledUp.movedPx}px (row ${marked.key})`);

  // ── Jump to latest, then the stream at the end ──
  await page.locator('.h5-chat-latest')[wide ? 'click' : 'tap']();
  await sleep(600);
  found.jump = { shortPx: round(await atEnd(page)) };
  fail(found.jump.shortPx <= 2, `"Jump to latest" landed ${found.jump.shortPx}px short of the end`);
  await probeStart(page);
  await stream('second', `live2-${size}`);
  run = await probeStop(page);
  found.streamAtEnd = { worstGapPx: round(run.gap), blankPx: round(run.blank), frameP95ms: run.frameP95 };
  fail(run.gap <= 2, `streaming at the end: ${run.gap}px behind the end in a frame`);

  // ── A folded run opens below the reader's eye, then one above the view opens: the row they look at stays ──
  const folded = await page.evaluate(async () => {
    const view = document.querySelector('.h5-chat-scroll');
    view.scrollTop = view.scrollHeight / 2;
    for (let frame = 0; frame < 20; frame += 1) await new Promise(requestAnimationFrame);
    const top = view.getBoundingClientRect().top;
    const folds = [...view.querySelectorAll('.h5-chat-fold')];
    const places = () => window.__probe.read().rows;
    const measure = async fold => {
      const before = new Map(places());
      fold.click();
      for (let frame = 0; frame < 12; frame += 1) await new Promise(requestAnimationFrame);
      const after = places();
      const own = fold.closest('[data-key]').offsetTop;
      // The rows that were on the screen above the opened line (all of them, for a line above the view) keep their place.
      const kept = [...before].filter(([key]) => after.has(key) && (own < view.scrollTop || view.querySelector(`[data-key="${CSS.escape(key)}"]`).offsetTop <= own));
      return { moved: Math.max(0, ...kept.map(([key, at]) => Math.abs(after.get(key) - at))), rows: kept.length };
    };
    const below = folds.find(fold => fold.getBoundingClientRect().top > top + view.clientHeight / 2);
    const above = [...folds].reverse().find(fold => fold.getBoundingClientRect().bottom < top);
    return { below: await measure(below), above: await measure(above) };
  });
  found.folds = folded;
  fail(folded.below.rows > 0 && folded.below.moved <= 2, `a run opened below: rows above moved ${folded.below.moved}px (${folded.below.rows} rows)`);
  fail(folded.above.rows > 0 && folded.above.moved <= 2, `a run opened above the view: the view moved ${folded.above.moved}px (${folded.above.rows} rows)`);
  // At the end, a run that is near the end opens in place; the view does not jump to the new end.
  engine.chat.push({ type: 'sdk', message: fx.assistant(`m-fold-${size}`, [fx.toolUse(`fa-${size}`, 'Bash', { command: 'ls' }), fx.toolUse(`fb-${size}`, 'Bash', { command: 'pwd' })]) });
  engine.chat.push({ type: 'sdk', message: fx.userResult(`fa-${size}`, 'a') });
  engine.chat.push({ type: 'sdk', message: fx.userResult(`fb-${size}`, 'b') });
  engine.chat.push({ type: 'sdk', message: fx.assistant(`m-after-${size}`, [fx.text('Done.')]) });
  await page.getByText('Done.').last().waitFor({ state: 'attached', ...WAIT });
  await sleep(300);
  const atLast = await page.evaluate(async () => {
    const view = document.querySelector('.h5-chat-scroll');
    view.scrollTop = view.scrollHeight;
    for (let frame = 0; frame < 20; frame += 1) await new Promise(requestAnimationFrame);
    const fold = [...view.querySelectorAll('.h5-chat-fold')].pop();
    const before = fold.getBoundingClientRect().top;
    fold.click();
    for (let frame = 0; frame < 12; frame += 1) await new Promise(requestAnimationFrame);
    const moved = Math.abs(fold.getBoundingClientRect().top - before);
    fold.click();
    for (let frame = 0; frame < 12; frame += 1) await new Promise(requestAnimationFrame);
    view.scrollTop = view.scrollHeight;
    return moved;
  });
  found.foldAtEndPx = round(atLast);
  fail(atLast <= 2, `a run opened at the end moved by ${atLast}px`);

  // ── Older history arrives at the top ──
  await page.evaluate(() => { const b = document.querySelector('.h5-chat-scroll'); window.__older = b.scrollTop; });
  let drift = 0;
  let pages = 0;
  for (let i = 0; i < 4; i += 1) {
    const before = engine.chat.calls.filter(call => call.path.endsWith('/history') && call.before).length;
    const row = await page.evaluate(async () => {
      document.querySelector('.h5-chat-scroll').scrollTop = 100;
      // A list that draws only what is near has nothing there yet: wait until it has.
      for (let frame = 0; frame < 30 && !window.__probe.read().rows.size; frame += 1) await new Promise(requestAnimationFrame);
      const { rows, view } = window.__probe.read();
      if (!rows.size) return { key: '', top: 0 };
      const [key, top] = [...rows].reduce((best, entry) => (Math.abs(entry[1] - view / 2) < Math.abs(best[1] - view / 2) ? entry : best));
      return { key, top };
    });
    await sleep(900);
    const now = await where(page, row.key);
    if (engine.chat.calls.filter(call => call.path.endsWith('/history') && call.before).length > before) pages += 1;
    drift = Math.max(drift, now === null ? 9999 : Math.abs(now - row.top));
  }
  found.olderHistory = { pages, movedPx: round(drift) };
  fail(pages > 0, 'no older page was read');
  fail(drift <= 2, `older history: the view moved ${drift}px when it arrived`);

  // ── Fast scrolling: nothing blank ──
  await probeStart(page);
  for (let i = 0; i < 30; i += 1) {
    await page.evaluate(step => { document.querySelector('.h5-chat-scroll').scrollTop += step; }, i < 15 ? 1400 : -1400);
    await sleep(40);
  }
  run = await probeStop(page);
  found.fast = { blankPx: round(run.blank), frameP95ms: run.frameP95 };
  fail(run.blank <= 4, `fast scrolling: a blank area of ${run.blank}px`);
  found.dom = await page.evaluate(() => ({ elements: document.querySelector('.h5-chat-scroll').getElementsByTagName('*').length, rows: document.querySelectorAll('.h5-chat-scroll [data-key]').length }));
  // The scroll bar's thumb keeps its size and place while nothing new arrives: the total height does not change under the person.
  const changed = found.wheel ? found.wheel.heightChangedPx : found.fling.heightChangedPx;
  fail(changed <= 4, `scrolling up: the scroll height changed by ${changed}px`);
  fail(errors.length === 0, `page errors: ${errors}`);
  await context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const engine = createEngine();
  const server = engine.app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  let browser = null;
  const failures = [];
  const report = {};
  try {
    browser = await chromium.launch();
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const size of ['computer', 'phone']) await scrolling(browser, engine, base, size, failures, report);
    console.log(JSON.stringify(report));
    assert.deepEqual(failures, []);
    console.log('ok claude chat scrolling');
  } finally {
    if (browser) await browser.close();
    server.close();
    for (const res of engine.chat.streams) res.end();
  }
})().catch(error => { console.error(error); process.exit(1); });
