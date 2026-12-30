// A selection in the Claude chat view paints the selected text only ("Selecting text" in docs/design/claude-chat-page.md), on a computer against a
// stand-in engine with the `/chat` routes of test-support/claude-chat-fixtures.js. Claude is never started.
// A triple-click ends at the start of the next block, and WebKit paints such a range as bars over the gaps in between. The gaps beside and under the
// selected line must keep their pixels, for the person's message and an answer's last line; a drag across messages still selects all of them.
// Runs in Chromium, and in WebKit when it is installed (`npx playwright install webkit`): only WebKit paints the bars.
// SCREENSHOTS=<dir> saves the pictures.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { webkit } = require('playwright');
const { settled } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');
const kit = require('./h5-input-row-kit.cjs');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chat-select-'));
const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 15000 };
const CWD = '/work/fix-login';
const MINE = 'Run the build and fix the warning.';
const LAST = 'The build passes now. The lint step still reports one unused variable.';

function createApp() {
  const chat = fx.createChatStub({ history: fx.historyMessages(CWD), info: { ...fx.INFO, cwd: CWD } });
  const app = express();
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  app.get('/auth/me', (req, res) => res.json({ effective_work_dir: '/work' }));
  app.get('/api/remote-servers', (req, res) => res.json([]));
  app.get('/api/task-groups', (req, res) => res.json([{ key: 'doing', name: 'In progress', sort_order: 1 }]));
  app.get('/api/tasks', (req, res) => res.json([{ id: 1, title: 'Fix login', status: 'doing', work_dir: CWD }]));
  app.get('/api/tasks/1/terminals', (req, res) => res.json([{ terminal_id: 't1', title: 'Claude 1', agent: 'claude', ui: 'chat', session_id: 'sess-1', work_dir: CWD }]));
  app.post('/api/tasks/1/terminal/ack', (req, res) => res.json({ success: true }));
  app.get('/api/system/version', (req, res) => res.json({ app_version: '0.0.0', boot_id: 'b1' }));
  chat.mount(app, '/api/tasks/1/terminals/t1/chat', express);
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  return app;
}

// The strips between the blocks: under the person's message, over the next answer, right of the answer's last line and under it.
const stripsOf = page => page.evaluate(() => {
  const box = node => node.getBoundingClientRect();
  const all = selector => [...document.querySelectorAll(selector)];
  const bubble = box(all('.h5-chat-bubble').at(-1));
  const answer = all('.h5-chat-md').at(-1);
  const column = box(document.querySelector('.h5-chat-scroll [data-rows]'));
  const paragraph = box(answer.querySelector('p'));
  const range = document.createRange();
  range.selectNodeContents(answer.querySelector('p'));
  const line = range.getClientRects()[0];
  // What stands between the message and the answer: the steps line.
  const steps = box(all('.h5-chat-steps-head, .h5-chat-scroll [data-key] [aria-expanded]').filter(node => box(node).top > bubble.bottom && box(node).bottom < paragraph.top)[0]);
  const strip = (name, left, top, right, bottom) => ({ name, x: Math.ceil(left), y: Math.ceil(top), width: Math.floor(right - left), height: Math.floor(bottom - top) });
  return [
    strip('under the message', column.left + 20, bubble.bottom + 1, column.right - 20, steps.top - 1),
    strip('over the answer', column.left + 20, steps.bottom + 1, column.right - 20, line.top - 2),
    strip('right of the last line', line.right + 8, line.top + 2, column.right - 20, line.bottom - 2),
    strip('under the last line', column.left + 20, paragraph.bottom + 1, column.right - 20, paragraph.bottom + 6),
  ];
});

async function run(name, browser, base) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}/h5?openTerminal=local:1:t1`);
  await page.waitForFunction(() => document.querySelector('.h5-chat-md p') && document.querySelectorAll('.h5-chat-bubble').length > 1 && document.querySelector('.h5-chat-model-name'), null, WAIT);
  await settled(page);
  const picture = async what => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `chat-select-${name}-${what}.png`) }); };
  const clear = async () => { await page.evaluate(() => getSelection().removeAllRanges()); await page.mouse.move(5, 5); await settled(page); };
  const selected = () => page.evaluate(() => getSelection().toString().trim());

  await clear();
  const strips = await stripsOf(page);
  for (const strip of strips) assert.ok(strip.width > 0 && strip.height > 0, `${name}: there is a gap ${strip.name}: ${JSON.stringify(strip)}`);
  const pixels = () => Promise.all(strips.map(({ name: _, ...clip }) => page.screenshot({ clip })));
  const plain = await pixels();
  const check = async (locator, text, what) => {
    for (const clickCount of [2, 3]) {
      await clear();
      const at = await locator.evaluate(node => { const range = document.createRange(); range.selectNodeContents(node); const b = range.getClientRects()[0]; return { x: b.left + 12, y: b.top + b.height / 2 }; });
      await page.mouse.click(at.x, at.y, { clickCount });
      const got = await selected();
      if (clickCount === 3) assert.equal(got, text, `${name}: a triple-click selects ${what}`);
      else assert.ok(got && text.startsWith(got), `${name}: a double-click selects a word of ${what}: ${got}`);
      await picture(`${what.replace(/\W+/g, '-')}-${clickCount}`);
      // The pointer goes away: what a hover shows is not the selection's.
      await page.mouse.move(5, 5);
      await settled(page);
      const after = await pixels();
      strips.forEach((strip, i) => assert.ok(plain[i].equals(after[i]), `${name}: no highlight ${strip.name} after ${clickCount} clicks on ${what}`));
    }
  };
  await check(page.locator('.h5-chat-bubble').last().locator('span').first(), MINE, 'my message');
  await check(page.locator('.h5-chat-md').last().locator('p').first(), LAST, 'the last line of the answer');

  // A drag from my message down into the next answer selects both.
  await clear();
  const from = await page.locator('.h5-chat-bubble').last().locator('span').first().boundingBox();
  const to = await page.locator('.h5-chat-md').last().locator('p').first().boundingBox();
  await page.mouse.move(from.x + 1, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width - 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  const dragged = await selected();
  assert.ok(dragged.startsWith(MINE) && dragged.includes(LAST), `${name}: a drag across messages selects both: ${dragged}`);
  assert.deepEqual(errors, [], `${name}: no page errors`);
  await context.close();
}

(async () => {
  const server = await new Promise(resolve => { const s = createApp().listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://localhost:${server.address().port}`;
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  try {
    const engines = [['chromium', () => kit.launch()]];
    if (fs.existsSync(webkit.executablePath())) engines.push(['webkit', () => webkit.launch()]);
    else console.log('WebKit is not installed: only Chromium was checked');
    for (const [name, launch] of engines) {
      const browser = await launch();
      try { await run(name, browser, base); console.log(`${name}: ok`); } finally { await browser.close(); }
    }
    console.log('chat select: ok');
  } finally { server.close(); }
})().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
