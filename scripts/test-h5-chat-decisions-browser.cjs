// "Decisions that wait for the person" on the page (docs/design/claude-chat-decisions.md, "The page") in real headless Chromium at 390x844 with touch
// and 1440x900 with a mouse, against a stand-in engine (test-support/claude-chat-fixtures.js; Claude is never started):
// - the block at the place of the record call, the strip on the input box (one question, then three, several turns and a reload later), the list
//   (a phone's sheet, a computer's panel); an answer from each of the three places, "Other…", "Not needed" with Undo, "Jump to the question";
// - a request card at the same time, an answer that came from another device first (409), an engine without decisions, a queued answer and the line
//   under the waiting messages; the conversation stays at its end, or where a reader left it, when the strip comes and goes;
// - with six background tasks in their rows under the box: the strip on the box, the conversation's end in view and the list in its room.
// SCREENSHOTS=<dir> saves the pictures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const express = require('express');
const { settled } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chat-decisions-'));
const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 10000 };

const make = (id, question, extra = {}) => ({
  id, question, reason: 'Both can be built; the files differ.', recommended: 1, going_with: null, state: 'open', created_at: Date.now() - 7200000, resolved_at: null, tool_use_id: null,
  options: [{ label: 'A', consequence: 'both rows go into the box' }, { label: 'B', consequence: 'the rows stay outside, as now' }], ...extra,
});
const ROWS = make('d_000000000001', 'Two rows in the box: plan A or B?', { tool_use_id: 'toolu_d1' });
const LINES = make('d_000000000002', 'How many background tasks are listed?', {
  tool_use_id: 'toolu_d2', recommended: 0, going_with: 0, options: [{ label: '5 rows', consequence: 'the rest behind +N more' }, { label: '3 rows', consequence: 'less room taken' }, { label: '8 rows', consequence: 'all on one screen' }],
});
const ZH = make('d_000000000003', '\u6253\u5b57\u65f6\u4efb\u52a1\u884c\u4fdd\u7559\u5417\uff1f', {
  tool_use_id: 'toolu_d3', recommended: 0, options: [{ label: '\u4fdd\u7559', consequence: '\u968f\u65f6\u770b\u5f97\u5230' }, { label: '\u9690\u85cf', consequence: '\u7559\u7ed9\u5bf9\u8bdd' }],
});

function createEngine() {
  const chat = fx.createChatStub({ history: fx.historyMessages('/home/t/tasks/self'), info: { ...fx.INFO, cwd: '/home/t/tasks/self' }, pageSize: 2500 });
  chat.decisions = [];
  const app = express();
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  app.get('/auth/me', (req, res) => res.json({ effective_work_dir: '/home/t/tasks' }));
  app.get('/api/remote-servers', (req, res) => res.json([]));
  app.get('/api/task-groups', (req, res) => res.json([{ key: 'doing', name: 'Doing', sort_order: 1 }]));
  app.get('/api/tasks', (req, res) => res.json([{ id: 1, title: 'SELF-TAGENT', status: 'doing', work_dir: '/home/t/tasks/self' }]));
  app.get('/api/system/version', (req, res) => res.json({ app_version: '0.0.0', boot_id: 'b1' }));
  app.all('/api/system/*', (req, res) => res.json({ status: 'current', is_update_admin: false }));
  app.get('/api/tasks/1/terminals', (req, res) => res.json([{ terminal_id: 't1', title: 'Chat one', agent: 'claude', ui: 'chat', session_id: 'sess-1', work_dir: '/home/t/tasks/self' }]));
  app.post('/api/tasks/1/terminal/ack', (req, res) => res.json({ success: true }));
  chat.mount(app, '/api/tasks/1/terminals/t1/chat', express);
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  return { app, chat };
}

const pages = [];
async function until(check, message, timeout = 10000) {
  const end = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out: ${message}`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}
const shot = async (page, name) => { if (SHOTS) { await settled(page); await page.screenshot({ path: path.join(SHOTS, name) }); } };
async function openChat(t) {
  const { page, wide } = t;
  const shown = page.locator('#h5-terminal .h5-chat-answer').first();
  if (!(await shown.isVisible().catch(() => false))) {
    await page.waitForTimeout(300); // the start may open the session by itself
    if (!(await shown.isVisible())) {
      if (!wide && !(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
      const row = page.locator('#h5-tasks .h5-terminal-row[data-session="t1"] .h5-terminal-main');
      const task = page.locator('#h5-tasks .h5-task-title:text-is("SELF-TAGENT")');
      await task.waitFor(WAIT);
      if (!wide) await settled(page);
      if (!(await row.isVisible())) await (wide ? task.click() : task.tap());
      await row.or(shown).first().waitFor(WAIT);
      if (!(await shown.isVisible())) await (wide ? row.click() : row.tap());
    }
  }
  await shown.waitFor(WAIT);
  await settled(page);
}
async function openPage(browser, base, wide, { lang = 'en' } = {}) {
  const context = await browser.newContext({
    ...(wide ? { viewport: { width: 1440, height: 900 } } : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }), ...(SHOTS ? { deviceScaleFactor: wide ? 2 : 3 } : {}),
  });
  if (lang === 'zh') await context.addInitScript(() => { try { localStorage.setItem('ta-lang', 'zh'); } catch { /* not the page origin */ } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  pages.push(page);
  await page.goto(`${base}/h5`);
  return { context, page, errors, wide };
}

// A message as the live stream says it, kept in the history too (a reload reads it from there, as from the real server).
let entries = 0;
function say(chat, message, human) {
  entries += 1;
  chat.history.push({ uuid: fx.uuid(5000 + entries), type: message.type, message: message.message, parent_tool_use_id: null, timestamp: new Date().toISOString() });
  if (!human) chat.push({ type: 'sdk', message });
}
// The record calls and what Claude went on with.
function ask(chat, decision, after = 'I go on with what it does not touch.') {
  chat.setDecisions([...chat.decisions, decision]);
  const n = decision.tool_use_id;
  say(chat, fx.assistant(`m-${n}`, [fx.toolUse(n, 'mcp__t-agent-decisions__record_decision', { question: decision.question })]));
  say(chat, fx.userResult(n, [fx.text(`Recorded as decision ${decision.id}.`)]));
  say(chat, fx.assistant(`m-${n}-after`, [fx.text(after)]));
}
let turns = 0;
const answerTurns = chat => {
  for (let count = 0; count < 8; count += 1) {
    const i = turns++ % 1000;
    chat.push({ type: 'user', id: `u-later-${i}`, text: `Something else, number ${i}.`, images: 0, source: 'page' });
    say(chat, { type: 'user', message: { role: 'user', content: `Something else, number ${i}.` } }, true);
    say(chat, fx.assistant(`m-later-${i}`, [fx.text(`Done with number ${i}.\n\nThe checks pass and nothing is committed yet.`)]));
  }
};
// Six sub-agents at work in the background, of the shape of the server's records: five rows under the box and "+1 more".
const sixTasks = () => Array.from({ length: 6 }, (_, i) => ({
  id: `task${i}`, tool_use_id: `toolu_task${i}`, type: 'local_agent', agent_type: 'Explore', description: `Search job ${i}`, status: 'running', background: true, summary: null, output_file: null, ended_at: null, started_at: Date.now() - 60000 + i * 1000,
}));
async function withTasks(t, chat, name) {
  const { page, wide } = t;
  const setTasks = tasks => { chat.tasks = tasks; chat.push({ type: 'tasks', tasks }); };
  setTasks(sixTasks());
  await page.locator('.h5-chat-taskmore').waitFor(WAIT);
  await settled(page);
  assert.equal(await page.locator('.h5-chat-taskrow').count(), 5);
  assert.equal(await atEnd(page), true, 'the end stays in view with the task rows');
  assert.ok(Math.abs(await gapToBox(page)) <= 1, `the strip stands on the box over the task rows (${await gapToBox(page)})`);
  const more = await page.locator('.h5-chat-taskmore').boundingBox();
  assert.ok(more.y + more.height <= page.viewportSize().height + 0.5, 'the last row is on the screen');
  await shot(page, `${name}-with-tasks.png`);
  await press(t, strip(page).locator('.h5-chat-strip-open'));
  const list = page.locator('.h5-chat-decisions');
  await list.waitFor(WAIT);
  await settled(page);
  const panel = await list.boundingBox();
  if (wide) {
    const [area, bar] = [await page.locator('.h5-chat-root').boundingBox(), await strip(page).boundingBox()];
    assert.ok(panel.y >= area.y && panel.y + panel.height <= bar.y + 1, `the list is in the chat's room, over the strip (${JSON.stringify({ panel, area, bar })})`);
    await page.keyboard.press('Escape');
  } else {
    assert.ok(panel.y >= 0 && panel.y + panel.height <= page.viewportSize().height + 0.5, `the sheet is on the screen (${JSON.stringify(panel)})`);
    await page.keyboard.press('Escape');
  }
  await list.waitFor({ state: 'detached', ...WAIT });
  setTasks([]);
  await page.locator('.h5-chat-taskrows').waitFor({ state: 'detached', ...WAIT });
  await settled(page);
  assert.equal(await atEnd(page), true, 'the end stays in view when the rows go');
}
const calls = (chat, suffix) => chat.calls.filter(call => call.method === 'POST' && call.path.endsWith(suffix));
const strip = page => page.locator('.h5-chat-strip');
const block = (page, id) => page.locator(`.h5-chat-scroll .h5-chat-decision[data-decision="${id}"]`);
const atEnd = page => page.locator('.h5-chat-scroll').evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight < 2);
const press = (t, locator) => (t.wide ? locator.click() : locator.tap());
// The drawn height plus what its ::after adds: the height a finger has.
const reach = locator => locator.evaluate(node => { const after = getComputedStyle(node, '::after'); const own = node.getBoundingClientRect().height; return after.content === 'none' ? own : own - parseFloat(after.top) - parseFloat(after.bottom); });
const gapToBox = page => page.evaluate(() => Math.round(document.querySelector('#h5-bottom .h5-composer').getBoundingClientRect().top - document.querySelector('.h5-chat-strip > div:last-of-type').getBoundingClientRect().bottom));

async function run(browser, base, chat, wide) {
  const name = wide ? 'computer' : 'phone';
  turns = 0;
  chat.calls.length = 0;
  chat.sendNow = false;
  chat.state = 'idle';
  chat.pending = [];
  chat.decisions = [];
  chat.queue = [];
  chat.tasks = [];
  chat.events.length = 0;
  chat.history = fx.historyMessages('/home/t/tasks/self');
  const t = await openPage(browser, base, wide);
  const { page } = t;
  await openChat(t);
  assert.equal(await strip(page).count(), 0, 'nothing open: no strip');

  // One question: the block at its place, the strip on the box with the options in the line.
  ask(chat, ROWS);
  await block(page, ROWS.id).waitFor(WAIT);
  await strip(page).waitFor(WAIT);
  await settled(page);
  assert.equal(await atEnd(page), true, 'the end stays in view when the strip comes');
  assert.equal(await page.locator('.h5-chat-scroll .h5-chat-tool', { hasText: 'record_decision' }).count(), 0, 'no step for the call');
  assert.deepEqual(await block(page, ROWS.id).locator('.h5-chat-decision-option').evaluateAll(nodes => nodes.map(node => node.textContent)), ['BSuggested', 'A'], 'the recommended one first');
  assert.equal(await strip(page).locator('.h5-chat-decision-option').count(), 2);
  assert.ok(Math.abs(await gapToBox(page)) <= 1, `the strip stands on the box (${await gapToBox(page)})`);
  assert.ok((await strip(page).locator('.h5-chat-strip-open').boundingBox()).height <= 36, 'one line');
  if (!wide) {
    for (const target of [strip(page).locator('.h5-chat-decision-option').first(), strip(page).locator('.h5-chat-strip-open'), strip(page).locator('.h5-chat-strip-list'), block(page, ROWS.id).locator('.h5-chat-decision-drop')]) {
      assert.ok(await reach(target) >= 43.5, `44px to touch (${await reach(target)})`);
    }
  }
  await shot(page, `${name}-one.png`);
  // With the cursor in the box (on a phone the box then has two rows, and the strip stays one line on it).
  await press(t, page.locator('#h5-translate-input'));
  // The box takes its two rows a moment after the focus, then its controls fade in: the picture waits for that.
  await page.locator('#h5-bottom .h5-composer[data-two]').waitFor(WAIT);
  await settled(page);
  assert.ok(Math.abs(await gapToBox(page)) <= 1, `still on the box (${await gapToBox(page)})`);
  assert.equal(await atEnd(page), true);
  assert.ok((await strip(page).locator('.h5-chat-strip-open').boundingBox()).height <= 36);
  await shot(page, `${name}-focused.png`);
  await page.locator('#h5-translate-input').blur();
  await page.locator('#h5-bottom .h5-composer:not([data-two])').waitFor(WAIT);
  await settled(page);

  // Several turns later, and after a reload, it is still there.
  answerTurns(chat);
  await page.locator('.h5-chat-answer', { hasText: 'number 7.' }).waitFor(WAIT);
  await page.reload();
  await openChat(t);
  await strip(page).waitFor(WAIT);
  await page.locator('.h5-chat-answer', { hasText: 'number 7.' }).waitFor(WAIT);

  // Answered from the strip with one tap: a message of the person, the strip goes, the block says it.
  await press(t, strip(page).locator('.h5-chat-decision-option[data-option="1"]'));
  await strip(page).waitFor({ state: 'detached', ...WAIT });
  await page.locator('.h5-chat-user', { hasText: 'About "Two rows in the box: plan A or B": I choose B.' }).waitFor(WAIT);
  await until(async () => calls(chat, `/decisions/${ROWS.id}/answer`).length === 1, 'the answer route');
  assert.equal(calls(chat, `/decisions/${ROWS.id}/answer`)[0].body.option, 1);
  await settled(page);
  assert.equal(await atEnd(page), true, 'the end stays in view when the strip goes');

  // Three: the count and the newest; the list. A reader who scrolled up keeps the place when the strip comes.
  await page.locator('.h5-chat-scroll').evaluate(node => { node.scrollTop = node.scrollHeight - node.clientHeight - 300; });
  await page.locator('.h5-chat-latest').waitFor(WAIT);
  const rowAt = () => page.evaluate(() => { const box = document.querySelector('.h5-chat-scroll').getBoundingClientRect(); const rows = [...document.querySelectorAll('.h5-chat-scroll [data-key]')]; const first = rows.find(row => row.getBoundingClientRect().bottom > box.top + 1); return [first.dataset.key, Math.round(first.getBoundingClientRect().top - box.top)]; });
  const place = await rowAt();
  ask(chat, { ...ROWS, id: 'd_000000000004', tool_use_id: 'toolu_d4', created_at: Date.now() - 3000 });
  await strip(page).waitFor(WAIT);
  await settled(page);
  assert.deepEqual(await rowAt(), place, 'the reader keeps the place');
  await press(t, page.locator('.h5-chat-latest'));
  ask(chat, ZH);
  ask(chat, LINES, 'Another thing is yours to decide.');
  await until(async () => (await strip(page).getAttribute('data-count')) === '3', 'three open');
  assert.match(await strip(page).textContent(), /To decide 3.*How many background tasks/);
  assert.equal(await strip(page).locator('.h5-chat-decision-option').count(), 0);
  answerTurns(chat);
  await settled(page);
  await shot(page, `${name}-three.png`);
  await withTasks(t, chat, name);
  const before = await page.locator('.h5-chat-scroll').evaluate(node => [node.scrollTop, node.clientHeight]);
  await press(t, strip(page).locator('.h5-chat-strip-open'));
  const list = page.locator('.h5-chat-decisions');
  await list.waitFor(WAIT);
  await settled(page);
  assert.equal(await list.locator('.h5-chat-decision-item').count(), 3);
  assert.deepEqual(await list.locator('.h5-chat-decision-item').evaluateAll(nodes => nodes.map(node => node.dataset.decision)), [LINES.id, ZH.id, 'd_000000000004'], 'newest first');
  assert.match(await list.textContent(), /h ago/);
  const reason = list.locator('.h5-chat-decision-item').first().getByText('Both can be built; the files differ.');
  assert.deepEqual(await reason.evaluate(node => { const style = getComputedStyle(node); return [style.fontSize, parseFloat(style.paddingLeft) > 0]; }), ['12px', true], 'the reason is small and in line with the question');
  assert.match(await list.textContent(), /Went on with .5 rows./);
  assert.deepEqual(await page.locator('.h5-chat-scroll').evaluate(node => [node.scrollTop, node.clientHeight]), before, 'the conversation does not move');
  await shot(page, `${name}-list.png`);
  if (wide) {
    const [panel, box] = [await list.boundingBox(), await page.locator('#h5-bottom .h5-composer').boundingBox()];
    assert.ok(panel.width <= 760 && panel.y >= 0 && panel.y + panel.height <= box.y, 'over the column, above the box');
    await page.keyboard.press('Escape');
    await list.waitFor({ state: 'detached', ...WAIT });
    await press(t, strip(page).locator('.h5-chat-strip-list'));
    await list.waitFor(WAIT);
    await page.mouse.click(200, 200);
    await list.waitFor({ state: 'detached', ...WAIT });
    await press(t, strip(page).locator('.h5-chat-strip-list'));
    await list.waitFor(WAIT);
  }

  // Answered from the list: it stays open while others remain. The Chinese question is answered in Chinese, in an English page.
  await press(t, list.locator(`.h5-chat-decision-item[data-decision="${ZH.id}"] .h5-chat-decision-option[data-option="0"]`));
  await until(async () => (await list.locator('.h5-chat-decision-item').count()) === 2, 'one left the list');
  await until(async () => calls(chat, `/decisions/${ZH.id}/answer`).length === 1, 'the answer route');
  assert.equal(calls(chat, `/decisions/${ZH.id}/answer`)[0].body.message, '\u5173\u4e8e\u300c\u6253\u5b57\u65f6\u4efb\u52a1\u884c\u4fdd\u7559\u5417\u300d\uff1a\u9009 \u4fdd\u7559');

  // Jump to the question: the list closes and its block is in view.
  await press(t, list.locator(`.h5-chat-decision-item[data-decision="${LINES.id}"] .h5-chat-decision-jump`));
  await list.waitFor({ state: 'detached', ...WAIT });
  await until(async () => {
    const [inner, outer] = [await block(page, LINES.id).boundingBox(), await page.locator('.h5-chat-scroll').boundingBox()];
    return inner && inner.y >= outer.y - 1 && inner.y < outer.y + outer.height / 2;
  }, 'the block is in view');

  // "Not needed" at the block: gone at once, with Undo.
  await press(t, block(page, LINES.id).locator('.h5-chat-decision-drop'));
  await until(async () => (await block(page, LINES.id).getAttribute('data-state')) === 'dropped', 'dropped');
  assert.equal(await strip(page).getAttribute('data-count'), '1');
  const undo = page.locator('.h5-notice-action-button[data-action="Undo"]');
  await undo.waitFor(WAIT);
  await shot(page, `${name}-undo.png`);
  await press(t, undo);
  await until(async () => (await block(page, LINES.id).getAttribute('data-state')) === 'open', 'back');
  assert.equal(calls(chat, `/decisions/${LINES.id}/reopen`).length, 1);

  // "Other…": the quote goes into the box before what is typed, and what is sent answers the question.
  const box = page.locator('#h5-translate-input');
  await box.fill('neither');
  await press(t, block(page, LINES.id).locator('.h5-chat-decision-other'));
  assert.equal(await box.inputValue(), 'About "How many background tasks are listed": neither');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'h5-translate-input');
  await box.press('End');
  await box.type(', as many as fit');
  if (wide) await box.press('Enter'); else await page.locator('#h5-translate-send').tap().catch(() => box.press('Enter'));
  await until(async () => (await block(page, LINES.id).getAttribute('data-state')) === 'answered', 'answered in words');
  assert.equal(calls(chat, `/decisions/${LINES.id}/answer`)[0].body.text, 'neither, as many as fit');

  // Another device was first: the list is put right and said in words.
  const last = 'd_000000000004';
  chat.decisions = chat.decisions.map(item => (item.id === last ? { ...item, state: 'dropped' } : item)); // no event: this page does not know yet
  await press(t, strip(page).locator('.h5-chat-decision-option').first());
  await page.locator('.h5-notice', { hasText: 'already answered or dropped' }).first().waitFor(WAIT);
  await strip(page).waitFor({ state: 'detached', ...WAIT });

  // While Claude works the answer waits with the other messages; the line says when it goes in.
  chat.setState('running');
  ask(chat, { ...ROWS, id: 'd_000000000005', tool_use_id: 'toolu_d5' });
  await strip(page).waitFor(WAIT);
  chat.ask(fx.PERMISSION);
  await page.locator('.h5-chat-request').waitFor(WAIT);
  await settled(page);
  const [s, card] = [await strip(page).boundingBox(), await page.locator('.h5-chat-request').boundingBox()];
  assert.ok(s.y + s.height <= card.y + 1, 'the strip is over the request card');
  await shot(page, `${name}-request.png`);
  await press(t, strip(page).locator('.h5-chat-decision-option[data-option="1"]'));
  const hint = page.locator('.h5-chat-queue-hint');
  await page.locator('.h5-chat-queued').waitFor(WAIT);
  assert.equal(await hint.textContent(), 'Goes in after you answer');
  chat.resolve(fx.PERMISSION.id);
  await until(async () => (await hint.textContent()) === 'Goes in when this step ends', 'the step');
  const chip = await page.locator('.h5-chat-queued').boundingBox();
  await shot(page, `${name}-queued.png`);
  chat.offerSendNow();
  await page.locator('.h5-chat-send-now').waitFor(WAIT);
  assert.equal(await hint.isVisible(), false);
  assert.equal((await page.locator('.h5-chat-queued').boundingBox()).y, chip.y, 'the chip does not move');
  chat.offerSendNow(false);
  chat.handOver(chat.queue[0].id);
  await hint.waitFor({ state: 'detached', ...WAIT });
  chat.setState('idle');

  assert.deepEqual(t.errors, []);
  await t.context.close();
}

async function chinese(browser, base, chat) {
  chat.decisions = [];
  chat.events.length = 0;
  chat.history = fx.historyMessages('/home/t/tasks/self');
  const t = await openPage(browser, base, false, { lang: 'zh' });
  await openChat(t);
  ask(chat, ZH);
  await strip(t.page).waitFor(WAIT);
  await settled(t.page);
  await shot(t.page, 'phone-zh-one.png');
  ask(chat, LINES);
  ask(chat, ROWS);
  await until(async () => (await strip(t.page).getAttribute('data-count')) === '3', 'three');
  assert.match(await strip(t.page).textContent(), /\u7b49\u4f60\u51b3\u5b9a 3/);
  await shot(t.page, 'phone-zh-three.png');
  await t.page.locator('.h5-chat-strip-open').tap();
  await t.page.locator('.h5-chat-decisions').waitFor(WAIT);
  await shot(t.page, 'phone-zh-sheet.png');
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

async function without(browser, base, chat) {
  chat.decisions = null;
  chat.events.length = 0;
  chat.history = [...fx.historyMessages('/home/t/tasks/self'), { uuid: fx.uuid(900), type: 'assistant', parent_tool_use_id: null, message: { id: 'm-old', role: 'assistant', content: [fx.toolUse('toolu_old', 'mcp__t-agent-decisions__record_decision', { question: 'Old?' })] } }];
  const t = await openPage(browser, base, true);
  await openChat(t);
  assert.equal(await t.page.locator('.h5-chat-decision, .h5-chat-strip').count(), 0);
  assert.equal(await t.page.locator('.h5-chat-scroll', { hasText: 'record_decision' }).count(), 0);
  await t.context.close();
}

(async () => {
  const engine = createEngine();
  const server = await new Promise(resolve => { const s = engine.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
    await run(browser, base, engine.chat, false);
    await run(browser, base, engine.chat, true);
    await chinese(browser, base, engine.chat);
    await without(browser, base, engine.chat);
    console.log('decisions in a chat: ok');
  } catch (error) {
    if (SHOTS && pages.length) await pages[pages.length - 1].screenshot({ path: path.join(SHOTS, 'failed.png') }).catch(() => {});
    throw error;
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
