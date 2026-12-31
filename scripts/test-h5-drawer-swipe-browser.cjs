// The swipe on the page's content that pulls the task list out ("The swipe on the page's content" in docs/design/page-navigation.md), with real touch
// events through the DevTools protocol at 390 x 844, against a stand-in engine with a terminal, a chat and a shell notebook. Claude is never started.
// - a terminal in Fit mode: a swipe to the right from the middle follows the finger 1:1 and settles by a quarter of the width; a slanted or vertical
//   move stays the terminal's; the first 24px do nothing; a swipe goes on when new output replaces the text under the finger; not with a selection;
//   in Wide mode the middle pans the terminal;
// - a chat: the conversation does not scroll under a claimed swipe and does under a slanted or vertical one; no start on a wide code block, with text
//   selected, in the input box or on the Recent row; the side panel's left swipe still works, and so does a tap on a link or a step row afterwards;
// - a notebook: from a cell's output, not from its command;
// - not under a menu or a dialog, and not from the middle of another destination's page (the strip still does);
// - the same with reduced motion.
// SCREENSHOTS=<dir> saves pictures.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const express = require('express');
const { settled } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-drawer-swipe-'));
const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 10000 };
const CWD = '/work/fix-login';

const LONG = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1}: the page is built by esbuild and the chunks are written next to it.`).join('\n\n');
function history() {
  const [first] = fx.historyMessages(CWD);
  const entry = (uuid, type, message) => ({ ...first, uuid, type, message });
  const answer = `${LONG}\n\nSee [the notes](https://example.com/notes) for more.\n\n\`\`\`sh\necho ${'a-very-long-argument-'.repeat(12)}\n\`\`\`\n\nThe end.`;
  return [...fx.historyMessages(CWD), entry('long-u', 'user', { role: 'user', content: 'Explain it in full.' }), entry('long-a', 'assistant', { id: 'msg_long', role: 'assistant', content: [{ type: 'text', text: answer }] })];
}

function createEngine() {
  const chat = fx.createChatStub({ history: history(), info: { ...fx.INFO, cwd: CWD } });
  const terminals = [
    { terminal_id: 's1', title: 'Shell', session_id: 'shell-1', work_dir: CWD },
    { terminal_id: 't1', title: 'Claude chat', agent: 'claude', ui: 'chat', session_id: 'sess-1', work_dir: CWD },
    { terminal_id: 'n1', title: 'Notes', agent: 'notebook', notebook: 'notebooks/notebook.ipynb', work_dir: CWD },
  ];
  const cells = Array.from({ length: 6 }, (_, i) => ({ id: `c${i + 1}`, type: 'code', source: `echo ${i + 1}`, count: i + 1, state: 'done', exit: 0, duration_ms: 5, started_at: 1, ended_at: 2, lines: Array.from({ length: 12 }, (_, k) => `output ${i + 1}.${k + 1}`), dropped: 0 }));
  const notebook = { id: 'n1', task_id: 1, title: 'Notes', path: 'notebooks/notebook.ipynb', folder: CWD, revision: 1, kernel: { state: 'idle', shell: 'zsh', running: null, queue: [], waiting_input: false, counter: 6 }, cells };
  const app = express();
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  app.get('/auth/me', (req, res) => res.json({ effective_work_dir: '/work' }));
  app.get('/api/remote-servers', (req, res) => res.json([]));
  app.get('/api/task-groups', (req, res) => res.json([{ key: 'doing', name: 'In progress', sort_order: 1 }]));
  app.get('/api/tasks', (req, res) => res.json([{ id: 1, title: 'Fix login', status: 'doing', work_dir: CWD }]));
  app.get('/api/tasks/1/terminals', (req, res) => res.json(terminals));
  app.post('/api/tasks/1/terminal/ack', (req, res) => res.json({ success: true }));
  app.get('/api/system/version', (req, res) => res.json({ app_version: '0.0.0', boot_id: 'b1' }));
  app.get('/api/tasks/1/notebooks/n1', (req, res) => res.json(notebook));
  app.get('/api/tasks/1/notebooks/n1/events', (req, res) => { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ type: 'snapshot', notebook })}\n\n`); });
  app.post('/api/tasks/1/notebooks/n1/ops', express.json(), (req, res) => res.json({ success: true }));
  chat.mount(app, '/api/tasks/1/terminals/t1/chat', express);
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  return { app, chat };
}

const errors = [];
async function openPage(browser, base, { reduced = false, storage = {}, session = 's1' } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: reduced ? 'reduce' : 'no-preference', ...(SHOTS ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await context.addInitScript(values => {
    if (window !== window.top) return;
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
    const Real = window.WebSocket;
    window.sockets = [];
    window.WebSocket = class {
      constructor(url, protocols) {
        if (!String(url).includes('/terminal/ws')) return new Real(url, protocols); // eslint-disable-line no-constructor-return
        this.url = url; this.readyState = 0; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0);
      }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1; window.WebSocket.CONNECTING = 0;
    window.opened = [];
    window.open = url => { window.opened.push(String(url)); return null; };
  }, storage);
  if (session === 't1') { // a second session shown before: the Recent row is drawn from two on
    await page.goto(`${base}/h5?openTerminal=local:1:s1`);
    await page.waitForFunction(() => window.H5UI && window.H5UI.get().shownTarget?.terminalId === 's1', null, WAIT);
    await settled(page);
  }
  await page.goto(`${base}/h5?openTerminal=local:1:${session}`);
  await page.waitForFunction(id => window.H5UI && window.H5UI.get().shownTarget?.terminalId === id, session, WAIT);
  if (session === 's1') {
    await page.waitForFunction(() => window.sockets.some(s => s.readyState === 1), null, WAIT);
    const lines = Array.from({ length: 200 }, (_, i) => `line ${i + 1} of the output`).join('\r\n');
    await page.evaluate(data => window.sockets.at(-1).onmessage({ data: JSON.stringify({ type: 'history', data, cols: 40, rows: 20 }) }), `${lines}\r\n$ `);
    await page.waitForFunction(() => /line 200/.test(document.querySelector('.h5-xterm .xterm-rows')?.textContent || ''), null, WAIT);
  } else if (session === 't1') {
    await page.locator('.h5-chat-scroll a[href="https://example.com/notes"]').waitFor(WAIT);
  } else await page.locator('#h5-notebook .nb-scroll .nb-cells > *').first().waitFor(WAIT);
  await settled(page);
  return { context, page, finger: fingers(page, context) };
}

// One finger through the DevTools protocol; a drag in steps with pauses, so it stays under a flick.
function fingers(page, context) {
  let cdp = null;
  const send = async (type, x, y) => {
    cdp = cdp || await context.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  };
  const finger = {
    down: (x, y) => send('touchStart', x, y),
    move: (x, y) => send('touchMove', x, y),
    up: () => send('touchEnd'),
    async drag(from, to, { steps = 10, gap = 30, hold = 120, up = true } = {}) {
      await send('touchStart', from.x, from.y);
      for (let i = 1; i <= steps; i += 1) {
        await send('touchMove', from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
        await page.waitForTimeout(gap);
      }
      if (hold) await page.waitForTimeout(hold);
      if (up) await send('touchEnd');
    },
    // A swipe to the right of `dx` px (and `dy` down) from a point.
    swipe: (from, dx = 220, dy = 0, options) => finger.drag(from, { x: from.x + dx, y: from.y + dy }, options),
  };
  return finger;
}

const tasksOpen = page => page.evaluate(() => Boolean(window.H5UI.get().tasksOpen));
const paperX = page => page.evaluate(() => document.querySelector('#h5-tasks > .MuiDrawer-paper')?.getBoundingClientRect().left ?? null);
const settledOpen = async page => {
  await page.waitForFunction(() => { const el = document.querySelector('#h5-tasks > .MuiDrawer-paper'); return el && el.getBoundingClientRect().left === 0; }, null, WAIT);
  assert.equal(await tasksOpen(page), true);
};
const gone = page => page.waitForFunction(() => !document.getElementById('h5-tasks') && !window.H5UI.get().tasksOpen, null, WAIT);
const close = async page => { await page.evaluate(() => window.H5UI.actions.closeTasks()); await gone(page); };
const nothing = async (page, what) => { await page.waitForTimeout(150); assert.equal(await tasksOpen(page), false, `no drawer: ${what}`); };
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
const rect = (page, selector) => page.locator(selector).first().evaluate(node => { const b = node.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height, right: b.right, bottom: b.bottom }; });

async function opens(page, finger, from, what) {
  await finger.swipe(from);
  await settledOpen(page).catch(error => { throw new Error(`${what}: ${error.message}`); });
  await close(page);
}

// A menu and a dialog over the session page, and another destination: the middle starts nothing.
async function covered(page, finger, middle) {
  await page.locator('#h5-header-more').tap();
  await page.locator('#h5-header-more-menu').waitFor(WAIT);
  await finger.swipe(middle);
  await nothing(page, 'under a menu');
  await page.keyboard.press('Escape');
  await page.locator('#h5-header-more-menu').waitFor({ state: 'detached', ...WAIT });
  await page.locator('#h5-header-new-session').tap();
  await page.locator('.MuiModal-root:not(.MuiModal-hidden)').first().waitFor(WAIT);
  await settled(page);
  await finger.swipe(middle);
  await nothing(page, 'under a dialog');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.MuiModal-root:not(.MuiModal-hidden)'), null, WAIT);
  await page.evaluate(() => window.H5UI.actions.openSettings());
  await page.waitForFunction(() => window.H5UI.get().settingsOpen && document.querySelector('[data-nav-page]'), null, WAIT);
  await settled(page);
  await finger.swipe({ x: 180, y: 520 });
  await nothing(page, 'from the middle of another destination');
  await finger.swipe({ x: 40, y: 520 });
  await settledOpen(page);
  await close(page);
}

async function terminal(browser, base, reduced) {
  const name = `terminal${reduced ? '-reduced' : ''}`;
  const { context, page, finger } = await openPage(browser, base, { reduced });
  const box = await rect(page, '.h5-xterm');
  const middle = { x: 150, y: Math.round(box.y + box.height / 2) };
  const size = 320;
  const top = () => page.evaluate(() => document.querySelector('.h5-xterm .xterm-rows').firstElementChild.textContent.trim());

  await finger.swipe(middle, 150, 0, { up: false });
  assert.equal(await tasksOpen(page), true, `${name}: the middle pulls it out`);
  assert.ok(Math.abs(await paperX(page) - (150 - size)) <= 3, `${name}: it follows the finger 1:1, ${await paperX(page)}`);
  await shot(page, `${name}-mid`);
  await finger.up();
  await settledOpen(page);
  await close(page);
  await finger.swipe(middle, 50);
  await gone(page); // short of a quarter: back

  const before = await top();
  await finger.swipe(middle, 100, 60);
  await nothing(page, `${name}: slanted`);
  await finger.drag(middle, { x: middle.x + 4, y: middle.y + 160 });
  await nothing(page, `${name}: vertical`);
  await page.waitForFunction(was => document.querySelector('.h5-xterm .xterm-rows').firstElementChild.textContent.trim() !== was, before, WAIT); // the history scrolled
  await finger.swipe({ x: 10, y: middle.y });
  await nothing(page, `${name}: the first 24px`);
  await opens(page, finger, { x: 44, y: middle.y }, `${name}: the strip as before`);
  await finger.drag({ x: 260, y: middle.y }, { x: 40, y: middle.y });
  await nothing(page, `${name}: a swipe to the left`);

  // New output replaces the text the finger landed on: the swipe goes on.
  await finger.down(middle.x, middle.y);
  await finger.move(middle.x + 30, middle.y);
  await finger.move(middle.x + 60, middle.y);
  await page.evaluate(() => window.sockets.at(-1).onmessage({ data: JSON.stringify({ type: 'output', data: `\r\n${Array.from({ length: 60 }, (_, i) => `new ${i}`).join('\r\n')}` }) }));
  await page.waitForTimeout(200);
  await finger.move(middle.x + 180, middle.y);
  await page.waitForTimeout(60);
  assert.ok(Math.abs(await paperX(page) - (180 - size)) <= 3, `${name}: still following after new output, ${await paperX(page)}`);
  await page.waitForTimeout(120);
  await finger.up();
  await settledOpen(page);
  await close(page);

  // A word selected by a double tap.
  const word = await page.evaluate(y => {
    const row = [...document.querySelectorAll('.h5-xterm .xterm-rows > div')].find(node => node.getBoundingClientRect().bottom > y);
    const b = row.getBoundingClientRect();
    return { x: b.left + 12, y: b.top + b.height / 2 };
  }, middle.y);
  await page.touchscreen.tap(word.x, word.y);
  await page.touchscreen.tap(word.x, word.y);
  await page.waitForFunction(() => document.querySelector('.h5-xterm .xterm-selection > div'), null, WAIT);
  await finger.swipe(middle);
  await nothing(page, `${name}: with text selected`);
  await page.evaluate(() => window.sockets.at(-1).onmessage({ data: JSON.stringify({ type: 'output', data: '\r\n$ ' }) })); // new output clears it
  await page.waitForFunction(() => !document.querySelector('.h5-xterm .xterm-selection > div'), null, WAIT);
  await page.evaluate(() => document.activeElement?.blur());
  await settled(page);

  await covered(page, finger, middle);
  await context.close();
}

async function wide(browser, base) {
  const { context, page, finger } = await openPage(browser, base, { storage: { 'h5-terminal-width': 'wide' } });
  await page.locator('.h5-xterm.h5-wide').waitFor(WAIT);
  const box = await rect(page, '.h5-xterm');
  const y = Math.round(box.y + box.height / 2);
  const offset = () => page.evaluate(() => { const m = /translateX\((-?[\d.]+)px\)/.exec(document.querySelector('.h5-xterm .xterm-screen').style.transform); return m ? -Number(m[1]) : 0; });
  await finger.drag({ x: 300, y }, { x: 80, y });
  assert.ok(await offset() > 150, `wide: a pan to the left, ${await offset()}`);
  await finger.swipe({ x: 120, y }, 150);
  await nothing(page, 'wide: the middle pans the terminal');
  assert.ok(await offset() < 100, `wide: and back, ${await offset()}`);
  await finger.swipe({ x: 120, y }, 220);
  await finger.swipe({ x: 120, y }, 220);
  await nothing(page, 'wide: nor at its left end');
  await context.close();
}

async function chat(browser, base, engine, reduced) {
  const name = `chat${reduced ? '-reduced' : ''}`;
  const { context, page, finger } = await openPage(browser, base, { reduced, session: 't1' });
  const scroller = '.h5-chat-scroll';
  const top = () => page.evaluate(() => Math.round(document.querySelector('.h5-chat-scroll').scrollTop));
  const still = async () => { let was = await top(); for (let i = 0; i < 40; i += 1) { await page.waitForTimeout(120); const now = await top(); if (now === was) return now; was = now; } return was; };
  const box = await rect(page, scroller);
  const middle = { x: 150, y: Math.round(box.y + box.height / 2) };
  const at = await still();

  await finger.swipe(middle, 150, 20, { up: false });
  assert.equal(await tasksOpen(page), true, `${name}: the middle of the conversation`);
  assert.ok(Math.abs(await paperX(page) - (150 - 320)) <= 3, `${name}: 1:1, ${await paperX(page)}`);
  assert.equal(await top(), at, `${name}: the conversation does not scroll meanwhile`);
  await shot(page, `${name}-mid`);
  await finger.up();
  await settledOpen(page);
  await close(page);

  await finger.drag(middle, { x: middle.x + 3, y: middle.y + 200 });
  await nothing(page, `${name}: vertical`);
  const scrolled = await still();
  assert.ok(scrolled < at - 50, `${name}: a vertical scroll moves the conversation, ${at} -> ${scrolled}`);
  await finger.swipe(middle, 90, 120);
  await nothing(page, `${name}: slanted`);
  assert.ok(await still() < scrolled - 30, `${name}: a slanted scroll moves the conversation`);
  await page.locator(scroller).evaluate(node => { node.scrollTop = node.scrollHeight; });
  await still();

  // A wide code block scrolls sideways: its own, at its start too.
  const code = await page.evaluate(() => {
    const scrolls = node => node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(node).overflowX);
    const found = [...document.querySelectorAll('.h5-chat-scroll *')].filter(scrolls).at(-1);
    found.scrollIntoView({ block: 'center' });
    const b = found.getBoundingClientRect();
    return { x: 150, y: Math.round(b.top + b.height / 2), left: found.scrollLeft };
  });
  assert.equal(code.left, 0);
  await still();
  await finger.swipe(code);
  await nothing(page, `${name}: on a wide code block`);
  await page.locator(scroller).evaluate(node => { node.scrollTop = node.scrollHeight; });
  await still();

  await page.evaluate(() => window.getSelection().selectAllChildren(document.querySelector('.h5-chat-md')));
  await finger.swipe(middle);
  await nothing(page, `${name}: with text selected`);
  await page.evaluate(() => window.getSelection().removeAllRanges());

  // The box is one of the bottom rows (today's rule) until its field has the focus: then the finger is the caret's.
  await page.locator('#h5-translate-input').tap();
  await page.waitForFunction(() => document.activeElement?.id === 'h5-translate-input', null, WAIT);
  await settled(page);
  await page.waitForFunction(() => { // the box grows into two rows: wait until its text has stopped moving
    const node = document.getElementById('h5-translate-input');
    const top = node.getBoundingClientRect().top;
    const was = window.__fieldTop;
    window.__fieldTop = top;
    return was === top;
  }, null, { polling: 200, ...WAIT });
  const field = await rect(page, '#h5-translate-input');
  await finger.swipe({ x: 150, y: Math.round(field.y + field.height / 2) });
  await nothing(page, `${name}: in the input box`);
  await page.evaluate(() => document.activeElement?.blur());
  await settled(page);
  if (await page.locator('#h5-recent-row').isVisible()) {
    const row = await rect(page, '#h5-recent-row');
    await finger.swipe({ x: 90, y: Math.round(row.y + row.height / 2) }, 200);
    await nothing(page, `${name}: on the Recent row`);
  } else assert.fail(`${name}: no Recent row to check`);

  // The side panel still comes from the right.
  await finger.drag({ x: 390 - 40, y: middle.y }, { x: 80, y: middle.y });
  await page.locator('.h5-chat-panel').waitFor(WAIT);
  await settled(page);
  await finger.swipe({ x: 20, y: middle.y }, 60);
  await nothing(page, `${name}: under the side panel`);
  await page.locator('#h5-chat-panel-close').tap().catch(() => {});
  await page.waitForFunction(() => !document.querySelector('.h5-chat-panel'), null, WAIT);
  await settled(page);

  // A swipe that starts on a link opens the list and not the link; a tap afterwards opens it.
  const link = page.locator('.h5-chat-scroll a[href="https://example.com/notes"]');
  await link.evaluate(node => node.scrollIntoView({ block: 'center' }));
  await still();
  const spot = await rect(page, '.h5-chat-scroll a[href="https://example.com/notes"]');
  const from = { x: Math.round(Math.max(70, spot.x + 4)), y: Math.round(spot.y + spot.height / 2) };
  await finger.swipe(from);
  await settledOpen(page);
  await close(page);
  assert.deepEqual(await page.evaluate(() => window.opened), [], `${name}: a claimed swipe ends without a click`);
  const before = context.pages().length;
  await link.tap();
  for (let i = 0; i < 40 && context.pages().length === before && !(await page.evaluate(() => window.opened.length)); i += 1) await page.waitForTimeout(100);
  assert.ok(context.pages().length > before || (await page.evaluate(() => window.opened.length)) > 0, `${name}: a tap on the link still works`);
  await page.bringToFront();

  const step = page.locator('.h5-chat-scroll [aria-expanded]').first();
  await step.evaluate(node => node.scrollIntoView({ block: 'center' }));
  await still();
  const was = await step.getAttribute('aria-expanded');
  await opens(page, finger, middle, `${name}: elsewhere`);
  await step.tap();
  await page.waitForFunction(([node, old]) => node.getAttribute('aria-expanded') !== old, [await step.elementHandle(), was], WAIT);
  await settled(page);

  await covered(page, finger, middle);
  await context.close();
}

async function notebook(browser, base) {
  const { context, page, finger } = await openPage(browser, base, { session: 'n1' });
  const point = await page.evaluate(() => {
    const area = document.querySelector('#h5-notebook .nb-scroll').getBoundingClientRect();
    for (let y = area.top + area.height / 2; y < area.bottom; y += 6) {
      const at = document.elementFromPoint(150, y);
      if (at && at.closest('.nb-scroll') && !at.closest('textarea, button, .nb-code')) return { x: 150, y };
    }
    return null;
  });
  assert.ok(point, 'a cell output to start on');
  await opens(page, finger, point, 'notebook');
  const command = await rect(page, '#h5-notebook .nb-prompt textarea');
  await finger.swipe({ x: Math.round(Math.max(120, command.x + 60)), y: Math.round(command.y + command.height / 2) });
  await nothing(page, 'notebook: in the prompt field');
  await context.close();
}

(async () => {
  const engine = createEngine();
  const server = engine.app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    for (const reduced of [false, true]) {
      await terminal(browser, base, reduced);
      await chat(browser, base, engine, reduced);
    }
    await wide(browser, base);
    await notebook(browser, base);
    assert.deepEqual(errors, [], 'no page errors');
    console.log('drawer swipe ok');
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
