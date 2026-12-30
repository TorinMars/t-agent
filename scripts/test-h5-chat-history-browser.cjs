// Rewind, fork, find in chat and export (docs/design/claude-chat-history.md) in real headless Chromium against a
// stand-in engine (express on a free port) with the `/chat` routes of test-support/claude-chat-fixtures.js; Claude is never started.
// A computer with a mouse (1440x900) and a phone with touch (390x844):
// - the actions of the person's message: hover buttons and a bottom sheet, "Edit" first;
// - "Edit": the message and its pictures back in the box in one step, Undo, the refusal with a copy, while Claude answers, an image-only message;
// - the rewind dialog with its file list and warning, the message back in the box, the "Rewound" line and Undo; the list from the More menu, from
//   "/rewind" and from Esc Esc;
// - a fork from a message: the new session with its "Forked from" line and the message in its box;
// - find: the keys, the count, older and newer, the filters, a call inside a folded run brought into view, the phone's list;
// - export: the formats, thinking, the download.
// SCREENSHOTS=<dir> saves the pictures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const express = require('express');
const { settled } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 10000 };
const CWD = '/home/t/tasks/self';
const FIRST = 'How does the page get built?';
const SECOND = 'Run the build and fix the warning.';

function createEngine() {
  const chat = fx.createChatStub({ history: fx.historyMessages(CWD), info: { ...fx.INFO, cwd: CWD } });
  const forked = fx.createChatStub({ history: fx.historyMessages(CWD).slice(0, 11), info: { ...fx.INFO, cwd: CWD, session_id: 'sess-2', forked_from: { terminal_id: 't1', title: 'Chat one' } } });
  const terminals = [{ terminal_id: 't1', title: 'Chat one', agent: 'claude', ui: 'chat', session_id: 'sess-1', work_dir: CWD }];
  chat.fork = () => {
    const row = { terminal_id: 't2', title: 'Chat one (fork)', agent: 'claude', ui: 'chat', session_id: 'sess-2', work_dir: CWD };
    if (terminals.length === 1) terminals.push(row);
    return row;
  };
  const app = express();
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  app.get('/auth/me', (req, res) => res.json({ effective_work_dir: '/home/t/tasks' }));
  app.get('/api/remote-servers', (req, res) => res.json([]));
  app.get('/api/task-groups', (req, res) => res.json([{ key: 'doing', name: 'Doing', sort_order: 1 }]));
  app.get('/api/tasks', (req, res) => res.json([{ id: 1, title: 'SELF-TAGENT', status: 'doing', work_dir: CWD }]));
  app.get('/api/system/version', (req, res) => res.json({ app_version: '0.0.0', boot_id: 'b1' }));
  app.all('/api/system/*', (req, res) => res.json({ status: 'current', is_update_admin: false }));
  app.get('/api/tasks/1/terminals', (req, res) => res.json(terminals));
  app.post('/api/tasks/1/terminal/ack', (req, res) => res.json({ success: true }));
  chat.mount(app, '/api/tasks/1/terminals/t1/chat', express);
  forked.mount(app, '/api/tasks/1/terminals/t2/chat', express);
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  return { app, chat };
}

const pages = [];
async function openPage(browser, base, wide) {
  const context = await browser.newContext(wide ? { viewport: { width: 1440, height: 900 }, acceptDownloads: true } : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  pages.push(page);
  await page.goto(`${base}/h5`);
  const shown = page.locator('#h5-terminal .h5-chat-answer').first();
  await page.waitForTimeout(300); // the start may open the session by itself
  if (!(await shown.isVisible())) {
    if (!wide && !(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
    const task = page.locator('#h5-tasks .h5-task-title:text-is("SELF-TAGENT")');
    const row = page.locator('#h5-tasks .h5-terminal-row[data-session="t1"] .h5-terminal-main');
    await task.waitFor(WAIT);
    if (!(await row.isVisible())) await (wide ? task.click() : task.tap());
    await row.or(shown).first().waitFor(WAIT);
    if (!(await shown.isVisible())) await (wide ? row.click() : row.tap());
  }
  await shown.waitFor(WAIT);
  await settled(page);
  return { context, page, errors, wide };
}
async function until(check, message, timeout = 10000) {
  const end = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out: ${message}`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}
const shot = async (page, name) => { if (SHOTS) { await settled(page); await page.screenshot({ path: path.join(SHOTS, name) }); } };
const calls = (engine, suffix, method = 'POST') => engine.chat.calls.filter(call => call.method === method && call.path.endsWith(suffix));
const boxValue = (page, value) => page.waitForFunction(want => document.getElementById('h5-translate-input').value === want, value, WAIT);
const userRow = (page, text) => page.locator('.h5-chat-user', { hasText: text });
const more = async (page, wide, id) => {
  await (wide ? page.locator('#h5-header-more').click() : page.locator('#h5-header-more').tap());
  await (wide ? page.locator(id).click() : page.locator(id).tap());
};

async function messageAction(t, text, name) {
  const { page, wide } = t;
  if (wide) {
    await userRow(page, text).locator('.h5-chat-bubble').hover();
    await userRow(page, text).locator({ edit: '.h5-chat-edit-message', rewind: '.h5-chat-rewind-to', fork: '.h5-chat-fork-from' }[name]).click();
    return;
  }
  await userRow(page, text).locator('.h5-chat-bubble').tap();
  const sheet = page.locator('.h5-chat-pop');
  await sheet.waitFor(WAIT);
  await settled(page);
  assert.match(await sheet.locator('button').first().getAttribute('class'), /h5-chat-pop-edit/, 'Edit is the first action');
  for (const button of await sheet.locator('button').all()) assert.ok((await button.boundingBox()).height >= 44, 'a finger reaches the action');
  await shot(page, 'history-phone-actions.png');
  await sheet.locator(`.h5-chat-pop-${name}`).tap();
}

async function rewind(t, engine) {
  const { page, wide } = t;
  const kind = wide ? 'computer' : 'phone';
  const press = locator => (wide ? locator.click() : locator.tap());
  await messageAction(t, SECOND, 'rewind');
  const dialog = page.locator('.h5-chat-rewind');
  await dialog.waitFor(WAIT);
  await dialog.locator('.h5-chat-rewind-files').waitFor(WAIT);
  assert.equal(await dialog.locator('[data-value="both"]').getAttribute('aria-checked'), 'true', 'both by default');
  assert.match(await dialog.locator('.h5-chat-rewind-files').textContent(), /scripts\/build-page-bundles\.js/);
  assert.match(await dialog.textContent(), /This cannot be undone/);
  await shot(page, `history-${kind}-rewind.png`);
  await press(dialog.locator('[data-value="conversation"]'));
  assert.equal(await dialog.locator('.h5-chat-rewind-files').count(), 0, 'no files for the conversation alone');
  await press(dialog.locator('[data-value="both"]'));
  await press(dialog.locator('.h5-chat-rewind-go'));
  const line = page.locator('.h5-chat-rewound');
  await line.waitFor(WAIT);
  assert.match(await line.textContent(), /messages removed/);
  assert.equal(await userRow(page, SECOND).count(), 0);
  await boxValue(page, SECOND);
  assert.equal(calls(engine, '/rewind').at(-1).body.mode, 'both');
  await shot(page, `history-${kind}-rewound.png`);
  assert.equal(await line.locator('.h5-chat-undo-rewind').textContent(), 'Bring messages back');
  await press(line.locator('.h5-chat-undo-rewind'));
  await userRow(page, SECOND).waitFor(WAIT);
  await line.waitFor({ state: 'detached', ...WAIT });
  await boxValue(page, '');

  // The list of messages: the More menu, "/rewind" and (with a keyboard) Escape twice.
  const picker = page.locator('.h5-chat-rewind-pick');
  const closed = async () => { await press(picker.getByRole('button', { name: 'Cancel' })); await picker.waitFor({ state: 'detached', ...WAIT }); };
  await more(page, wide, '#h5-more-chat-rewind');
  await picker.waitFor(WAIT);
  assert.equal(await picker.locator('.h5-chat-pick').count(), 2);
  assert.match(await picker.locator('.h5-chat-pick').first().textContent(), /Run the build.*1 file/);
  await shot(page, `history-${kind}-picker.png`);
  await press(picker.locator('.h5-chat-pick').first());
  await dialog.waitFor(WAIT);
  await press(dialog.getByRole('button', { name: 'Cancel' }));
  await dialog.waitFor({ state: 'detached', ...WAIT });
  await page.locator('#h5-translate-input').fill('/rewind');
  await page.locator('#h5-translate-input').press('Escape'); // the "/" list
  await page.locator('#h5-translate-input').press('Enter');
  await picker.waitFor(WAIT);
  await closed();
  await page.locator('#h5-translate-input').fill('');
  if (wide) {
    await settled(page);
    await page.locator('.h5-chat-scroll').click({ position: { x: 4, y: 4 } });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await picker.waitFor(WAIT);
    await closed();
  }
}

async function editMessage(t, engine) {
  const { page, wide } = t;
  const kind = wide ? 'computer' : 'phone';
  const press = locator => (wide ? locator.click() : locator.tap());
  const input = page.locator('#h5-translate-input');
  const line = page.locator('.h5-chat-rewound');
  const edits = () => calls(engine, '/rewind/edit');
  const previews = calls(engine, '/rewind/preview').length;

  // One step: no dialog; the text before the draft; the files stay, and the line says so.
  await input.fill('and the tests');
  await messageAction(t, SECOND, 'edit');
  await line.waitFor(WAIT);
  assert.equal(await page.locator('.h5-chat-rewind').count(), 0, 'no dialog');
  assert.equal(edits().length, 1);
  assert.equal(calls(engine, '/rewind/preview').length, previews);
  assert.equal(await userRow(page, SECOND).count(), 0);
  await boxValue(page, `${SECOND}\n\nand the tests`);
  await until(() => input.evaluate(node => node === document.activeElement), 'the box has the focus');
  assert.match(await line.textContent(), /Files Claude changed stay as they are/);
  await shot(page, `history-${kind}-edited.png`);
  await press(line.locator('.h5-chat-undo-rewind'));
  await userRow(page, SECOND).waitFor(WAIT);
  await boxValue(page, 'and the tests');
  await input.fill('');

  // Refused: nothing is removed, a copy goes into the box.
  engine.chat.refuseEdit = { error: 'CHAT_REWIND_MID_TURN', message: 'This message was added while Claude was working. Rewind to the message that started that turn.' };
  await messageAction(t, SECOND, 'edit');
  await page.getByText('A copy is in the input box to send as a correction.').first().waitFor(WAIT);
  await boxValue(page, SECOND);
  assert.equal(await userRow(page, SECOND).count(), 1, 'nothing was removed');
  assert.equal(await line.count(), 0);
  await shot(page, `history-${kind}-edit-refused.png`);
  // The reason stays until it is closed.
  await press(page.locator('#h5-notices-host [aria-label="Close"]').first());
  await page.getByText('A copy is in the input box to send as a correction.').first().waitFor({ state: 'detached', ...WAIT });
  engine.chat.refuseEdit = null;
  await input.fill('');

  // While Claude answers the server stops the turn itself: the page sends no Stop of its own.
  engine.chat.setState('running');
  await page.locator('#h5-chat-stop').waitFor(WAIT);
  await messageAction(t, SECOND, 'edit');
  await line.waitFor(WAIT);
  await boxValue(page, SECOND);
  assert.equal(calls(engine, '/interrupt').length, 0);
  await press(line.locator('.h5-chat-undo-rewind'));
  await userRow(page, SECOND).waitFor(WAIT);
  await boxValue(page, '');

  // A message of pictures: they go back beside the box, and Undo takes them out.
  engine.chat.push({ type: 'user', id: 'pictured', text: 'Look at this screen', images: 2, source: 'page' });
  await userRow(page, 'Look at this screen').waitFor(WAIT);
  await messageAction(t, 'Look at this screen', 'edit');
  await line.waitFor(WAIT);
  await boxValue(page, 'Look at this screen');
  await until(async () => (await page.locator('.h5-chat-image').count()) === 2, 'the pictures are beside the box');
  await shot(page, `history-${kind}-edit-pictures.png`);
  await press(line.locator('.h5-chat-undo-rewind'));
  await until(async () => (await page.locator('.h5-chat-image').count()) === 0, 'Undo takes the pictures out');
  await boxValue(page, '');
}

// A waiting message: "Edit" and "Take back" side by side, a finger reaches each and they do not overlap.
async function editQueued(t, engine) {
  const { page, wide } = t;
  engine.chat.setState('running');
  engine.chat.setQueue([{ id: 'waits', text: 'Then run the tests and write down what failed.', images: 0, priority: 'next' }]);
  const chip = page.locator('.h5-chat-queued');
  await chip.waitFor(WAIT);
  await settled(page);
  const edit = await chip.locator('.h5-chat-edit-queued').boundingBox();
  const back = await chip.locator('.h5-chat-take-back').boundingBox();
  assert.ok(edit.x + edit.width <= back.x + 0.5, 'no overlap');
  if (!wide) assert.ok(edit.height >= 44 && back.height >= 44, 'a finger reaches both');
  await shot(page, `history-${wide ? 'computer' : 'phone'}-queued.png`);
  await (wide ? chip.locator('.h5-chat-edit-queued').click() : chip.locator('.h5-chat-edit-queued').tap());
  await chip.waitFor({ state: 'detached', ...WAIT });
  await boxValue(page, 'Then run the tests and write down what failed.');
  await page.locator('#h5-translate-input').fill('');
  engine.chat.setState('idle');
}

async function find(t, engine) {
  const { page, wide } = t;
  const kind = wide ? 'computer' : 'phone';
  const press = locator => (wide ? locator.click() : locator.tap());
  if (wide) await page.keyboard.press('Control+f'); else await more(page, wide, '#h5-more-chat-find');
  const bar = page.locator('.h5-chat-find-bar');
  await bar.waitFor(WAIT);
  const input = bar.locator('input');
  await until(() => input.evaluate(node => node === document.activeElement), 'the search box has the focus');
  await input.fill('build');
  const count = bar.locator('.h5-chat-find-count');
  await until(async () => /^1 of \d+$/.test(await count.textContent()), 'the count');
  const hits = page.locator('.h5-chat-find-hit');
  const all = await hits.count();
  assert.ok(all > 3);
  await shot(page, `history-${kind}-find.png`);
  await press(page.locator('.h5-chat-find-kinds [data-kind="you"]'));
  await until(async () => (await hits.count()) === 1, 'the person\'s messages only');
  assert.equal(calls(engine, '/search', 'GET').at(-1).kind, 'you');
  await press(page.locator('.h5-chat-find-kinds [data-kind="all"]'));
  await until(async () => (await hits.count()) === all, 'all again');
  if (wide) {
    await input.press('Enter');
    assert.match(await count.textContent(), /^2 of /);
    await input.press('Shift+Enter');
    assert.match(await count.textContent(), /^1 of /);
    assert.ok((await page.locator('#h5-terminal').boundingBox()).width < 1440 - 320, 'the results stand beside the conversation');
  } else {
    assert.equal(await page.locator('#h5-bottom').isVisible(), false, 'no input box under the list');
  }
  // A call that is folded away: its run and its output open.
  await input.fill('chunk 33');
  await until(async () => (await hits.count()) === 1, 'the one call');
  await press(hits.first());
  const call = page.locator('.h5-chat-scroll').getByText('chunk 33 written');
  await call.waitFor(WAIT);
  // The marked words themselves, not the box of the whole output.
  await until(() => page.evaluate(() => { const range = [...(CSS.highlights.get('h5-chat-find-current') || [])][0]; const box = range && range.getBoundingClientRect(); return Boolean(box && box.height && box.top > 0 && box.bottom < window.innerHeight); }), 'the match is in view');
  await until(() => page.evaluate(() => (CSS.highlights.get('h5-chat-find')?.size || 0) > 0), 'the word is marked');
  if (!wide) assert.equal(await page.locator('.h5-chat-find-results').count(), 0, 'the list closed');
  await shot(page, `history-${kind}-found.png`);
  await press(bar.locator('.h5-chat-find-close'));
  await bar.waitFor({ state: 'detached', ...WAIT });
  assert.equal(await page.evaluate(() => CSS.highlights.has('h5-chat-find')), false);
}

async function exportChat(t, engine) {
  const { page, wide } = t;
  const press = locator => (wide ? locator.click() : locator.tap());
  await more(page, wide, '#h5-more-chat-export');
  const dialog = page.locator('.h5-chat-export');
  await dialog.waitFor(WAIT);
  await press(dialog.locator('[data-value="json"]'));
  await press(dialog.locator('.h5-chat-export-thinking'));
  await until(() => calls(engine, '/export', 'GET').some(call => call.format === 'json' && call.thinking === '1'), 'asked with thinking');
  const go = dialog.locator('.h5-chat-export-go:not([disabled])');
  await go.waitFor(WAIT);
  await shot(page, `history-${wide ? 'computer' : 'phone'}-export.png`);
  // Plain http has no file sharing: the file is downloaded on a phone too.
  const [download] = await Promise.all([page.waitForEvent('download'), press(go)]);
  assert.equal(download.suggestedFilename(), 'Chat one.json');
  await dialog.waitFor({ state: 'detached', ...WAIT });
}

async function fork(t, engine) {
  const { page } = t;
  await messageAction(t, SECOND, 'fork');
  const line = page.locator('.h5-chat-forked');
  await line.waitFor(WAIT);
  assert.match(await line.textContent(), /Forked from.*Chat one/);
  assert.equal(calls(engine, '/fork').at(-1).body.message_id, fx.historyMessages(CWD).find(entry => entry.message.content === SECOND).uuid);
  await boxValue(page, SECOND);
  await shot(page, `history-${t.wide ? 'computer' : 'phone'}-forked.png`);
  await page.locator('#h5-translate-input').fill('');
  await (t.wide ? line.locator('.h5-chat-forked-from').click() : line.locator('.h5-chat-forked-from').tap());
  await userRow(page, SECOND).waitFor(WAIT);
}

async function main() {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const wide of [true, false]) {
      const engine = createEngine();
      const server = engine.app.listen(0);
      await new Promise(resolve => server.once('listening', resolve));
      const t = await openPage(browser, `http://127.0.0.1:${server.address().port}`, wide);
      assert.ok(fx.historyMessages(CWD).some(entry => entry.message.content === FIRST));
      await rewind(t, engine);
      await editMessage(t, engine);
      await editQueued(t, engine);
      await find(t, engine);
      await exportChat(t, engine);
      await fork(t, engine);
      assert.deepEqual(t.errors, []);
      await t.context.close();
      server.closeAllConnections();
      server.close();
      console.log(`ok - rewind, fork, find and export (${wide ? 'computer' : 'phone'})`);
    }
  } catch (error) {
    if (SHOTS) await Promise.all(pages.filter(page => !page.isClosed()).map((page, i) => page.screenshot({ path: path.join(SHOTS, `history-failed-${i}.png`) }).catch(() => {})));
    throw error;
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exit(1); });
