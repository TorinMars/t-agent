// The Recent row, the last row of the session page in touch input mode ("Recent row" in docs/design/session-switcher.md; RecentStrip.jsx), in real headless
// Chromium against a stand-in engine with two chats (the `/chat` routes of test-support/claude-chat-fixtures.js), a Claude terminal and a plain shell, whose
// sockets are stand-ins. The spoken message goes through the real route (routes/session-voice.js) over a stand-in message service; the page's voice input is
// a test double. Touches are sent through CDP.
// The handle's fan without its Recent button is checked in test/recent-row.test.js.
// - 390x844 (touch, English and Chinese): the row is the last row at the bottom edge, in a chat and a terminal; tile size, pitch, text, state borders and the
//   current mark; a tap switches and focuses the input, the current tile only focuses; a hold speaks to that session without switching (the capsule, a busy
//   one, sliding away, a plain shell); a sideways drag scrolls and records nothing; a drag up on the row (a tile, beside the tiles, a flick, over a keyboard) pulls
//   the sheet out of it, which follows the finger and switches and records nothing, a short one goes back and leaves the focus and keyboard; a swipe down, a tap
//   on the scrim and a chosen session collapse it into the row; reduced motion; a chat and a terminal; no sheet on a swipe up from the composer; the title opens the task list; the terminal keyboard stands below the row; one recent session: no row.
// - 1440x900 (a pointer): no row; the Recent button, the sheet and Cmd/Ctrl+J as before.
// SCREENSHOTS=<dir> saves the pictures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const express = require('express');
const { settled } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');

const { createSessionVoiceRouter } = require('../routes/session-voice');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 10000 };
const SPOKEN = 'run the tests again, please';

// The message service as the route sees it: what was sent, and a session whose run waits (a busy one).
const sends = [];
const busy = new Set();
const messages = {
  async send(caller, body, options) {
    sends.push({ caller, body, options });
    const id = `sm_${String(sends.length).padStart(16, '0')}`;
    return { run_id: id, state: 'waiting', target: {} };
  },
  async status(caller, id, wait) {
    const sent = sends[Number(id.slice(3)) - 1];
    if (busy.has(sent.body.target) && wait > 0) await new Promise(resolve => setTimeout(resolve, 50));
    return { id, state: busy.has(sent.body.target) ? 'waiting' : 'sent', target: {} };
  },
};

function createEngine() {
  const chat = fx.createChatStub({ history: fx.historyMessages('/home/t/self'), info: { ...fx.INFO, cwd: '/home/t/self' }, pageSize: 500 });
  const chats = [['t1', 'Chat one'], ['t2', 'Claude']].map(([id, title]) => ({ terminal_id: id, title, agent: 'claude', ui: 'chat', session_id: `sess-${id}`, work_dir: '/home/t/self' }));
  const terminals = [...chats, { terminal_id: 'a1', title: 'Claude', agent: 'claude' }, { terminal_id: 's1', title: 'zsh' }];
  const app = express();
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  app.get('/auth/me', (req, res) => res.json({ effective_work_dir: '/home/t' }));
  app.get('/api/remote-servers', (req, res) => res.json([]));
  app.get('/api/task-groups', (req, res) => res.json([{ key: 'doing', name: 'Doing', sort_order: 1 }]));
  app.get('/api/tasks', (req, res) => res.json([{ id: 1, title: 'SELF-TAGENT', status: 'doing', work_dir: '/home/t/self' }]));
  app.get('/api/system/version', (req, res) => res.json({ app_version: '0.0.0', boot_id: 'b1' }));
  app.all('/api/system/*', (req, res) => res.json({ status: 'current', is_update_admin: false }));
  app.get('/api/tasks/1/terminals', (req, res) => res.json(terminals));
  app.post('/api/tasks/1/terminal/ack', (req, res) => res.json({ success: true }));
  app.use('/api/session-voice', createSessionVoiceRouter({ messages, caller: () => ({ owner: 'me', task_id: 0, terminal_id: 'page' }) }));
  for (const { terminal_id: id } of chats) chat.mount(app, `/api/tasks/1/terminals/${id}/chat`, express);
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  return { app, chat };
}

const errors = [];
async function openPage(browser, base, { wide = false, zh = false, viewport = { width: 390, height: 844 } } = {}) {
  const context = await browser.newContext(wide
    ? { viewport: { width: 1440, height: 900 } }
    : { viewport, isMobile: true, hasTouch: true, deviceScaleFactor: SHOTS ? 2 : 1 });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(lang => {
    if (lang) localStorage.setItem('ta-lang', 'zh');
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1; window.WebSocket.CONNECTING = 0;
  }, zh);
  await page.goto(`${base}/h5`);
  await page.locator('.h5-header').waitFor(WAIT);
  // The voice input of the page, replaced by a double: it "hears" window.__words.
  await page.evaluate(words => {
    window.__words = words;
    window.__voice = [];
    window.VoiceInput = {
      enabled: true,
      attach({ textarea, button }) {
        let state = 'idle';
        return {
          enabled: true, get state() { return state; },
          prime() {}, unprime() {},
          start() { state = 'listening'; window.__voice.push('start'); button.dispatchEvent(new CustomEvent('voice-live')); return Promise.resolve(); },
          async finish() { state = 'idle'; window.__voice.push('finish'); textarea.value = window.__words; },
          cancel() { state = 'idle'; window.__voice.push('cancel'); },
        };
      },
    };
  }, SPOKEN);
  const cdp = wide ? null : await context.newCDPSession(page);
  return { context, page, cdp, wide, width: viewport.width, height: viewport.height };
}
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await settled(page); await page.screenshot({ path: path.join(SHOTS, name) }); } };
const shown = page => page.evaluate(() => window.H5UI.get().shownTarget && window.H5UI.get().shownTarget.terminalId);

// Shows one session from the task list, as a person would (that also notes it as a recent session).
async function show({ page, wide }, id) {
  await page.waitForTimeout(400);
  if ((await shown(page)) !== id) {
    if (!wide && !(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
    const row = page.locator(`#h5-tasks .h5-terminal-row[data-session="${id}"] .h5-terminal-main`).first();
    const task = page.locator('#h5-tasks .h5-task-title:text-is("SELF-TAGENT")');
    await task.waitFor(WAIT);
    if (!wide) await settled(page);
    if (!(await row.isVisible())) await (wide ? task.click() : task.tap());
    await row.waitFor(WAIT);
    await (wide ? row.click() : row.tap());
  }
  await page.waitForFunction(want => window.H5UI.get().shownTarget?.terminalId === want && !document.body.classList.contains('h5-tasks-open'), id, WAIT);
  await settled(page);
}

const touch = (cdp, type, point) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [{ x: point.x, y: point.y }] : [] });
const tile = id => `#h5-recent-row .h5-recent-tile[data-terminal="${id}"]`;
const centre = async (page, selector) => page.locator(selector).first().evaluate(node => { const r = node.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; });
const box = (page, selector) => page.locator(selector).first().evaluate(node => { const r = node.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }; });
// Holds a tile until the recording is up.
async function hold(t, id) {
  const at = await centre(t.page, tile(id));
  await touch(t.cdp, 'touchStart', at);
  await t.page.waitForTimeout(600);
  return at;
}
// (In Chinese the name in a sentence stands between invisible separators, which keep it from being translated: U+2063.)
const capsule = (page, text) => page.locator('.h5-notice', { hasText: text }).waitFor(WAIT);
const clearNotices = page => page.evaluate(() => window.H5UI.clearNotices());
const focused = page => page.evaluate(() => document.activeElement && document.activeElement.id);
const blur = page => page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); window.H5UI.actions.rowKeyboard?.(null); });

// The row is the last row of the page, at the bottom edge.
async function lastRow(t, what) {
  const row = await box(t.page, '#h5-recent-row');
  assert.ok(Math.abs(row.bottom - t.height) <= 1, `${what}: the row is at the bottom edge (${row.bottom})`);
  assert.ok(Math.abs(row.height - 53) <= 1, `${what}: 44px, the hairline and 8px under them (${row.height})`);
  // (The floating things, the handle and the answer keys, are no rows of the page.)
  assert.equal(await t.page.evaluate(() => [...document.querySelector('.h5-app').children].filter(node => node.getClientRects().length && !['absolute', 'fixed'].includes(getComputedStyle(node).position)).at(-1).id), 'h5-recent-row', `${what}: the last row`);
  const above = await t.page.evaluate(() => {
    const top = document.getElementById('h5-recent-row').getBoundingClientRect().top;
    return ['h5-terminal', 'h5-bottom'].map(id => { const node = document.getElementById(id); return node && node.getClientRects().length ? node.getBoundingClientRect().bottom - top : 0; });
  });
  assert.ok(above.every(over => over <= 1), `${what}: nothing lies under the row (${above})`);
}

async function phone(browser, base, { zh, viewport }) {
  const t = await openPage(browser, base, { zh, viewport });
  const { page } = t;
  await show(t, 's1');
  assert.equal(await page.locator('#h5-recent-row').count(), 0, 'one recent session: no row');
  for (const id of ['a1', 't2', 't1']) await show(t, id);
  await page.locator('#h5-recent-row').waitFor(WAIT);
  await page.waitForFunction(() => document.querySelectorAll('#h5-recent-row .h5-recent-tile').length === 4, null, WAIT);
  assert.equal(await page.locator('#h5-recent-row').getAttribute('aria-label'), zh ? '\u6700\u8fd1\u7684\u4f1a\u8bdd' : 'Recent sessions');
  await lastRow(t, 'chat');
  await shot(page, `chat-${zh ? 'zh-' : ''}${viewport.width}.png`);

  // The tiles: 28px high rounded rectangles, as wide as their two characters (34px at least), 6px apart, their tap areas side by side.
  const tiles = await page.locator('#h5-recent-row .h5-recent-tile').evaluateAll(nodes => nodes.map(node => {
    const r = node.getBoundingClientRect(); const face = node.querySelector('.h5-recent-face'); const f = face.getBoundingClientRect(); const s = getComputedStyle(face);
    return { id: node.dataset.terminal, left: r.left, width: r.width, height: r.height, face: { width: f.width, height: f.height, left: f.left }, look: [s.borderRadius, s.borderTopWidth, s.backgroundColor], text: node.textContent, current: node.getAttribute('aria-current'), label: node.getAttribute('aria-label') };
  }));
  for (const item of tiles) {
    assert.deepEqual([item.height, item.face.height, item.look[0], item.look[1]], [44, 28, '4px', '1px'], `tile ${item.id}`);
    assert.ok(item.face.width >= 34 && Math.abs(item.width - item.face.width - 6) < 0.5 && item.width >= 40, `tile ${item.id} is as wide as its text (${item.face.width}, ${item.width})`);
    if (item.current !== 'true') assert.equal(item.look[2], 'rgba(0, 0, 0, 0)', `tile ${item.id} has no fill`);
  }
  assert.equal(tiles[0].face.left, 12, '12px at the row\'s start');
  tiles.slice(1).forEach((item, index) => assert.ok(Math.abs(item.left - tiles[index].left - tiles[index].width) < 0.5, 'no gap between the tap areas'));
  assert.deepEqual(tiles.map(item => item.id), ['t1', 't2', 'a1', 's1'], 'most recently shown first');
  // Two sessions named Claude in one task: the task's "SE" for both, then "Ce" for both, then C1 and C2.
  assert.deepEqual(tiles.map(item => item.text), ['Ch', 'C2', 'C1', 'zs']); // the numbers go by the session's key (a1 before t2), not by the place
  assert.equal(tiles[0].current, 'true');
  assert.match(tiles[0].label, /^Chat one, SELF-TAGENT, /);
  assert.ok(tiles[0].label.endsWith(zh ? '\u5f53\u524d' : 'Current'), tiles[0].label);
  const bar = await page.locator(tile('t1')).evaluate(node => { const s = getComputedStyle(node, '::after'); return [s.height, s.bottom, s.width]; });
  assert.deepEqual(bar, ['2px', '0px', `${tiles[0].face.width}px`], 'the current bar, as wide as the tile');

  // The state is the product's own border (theme.sessionState), 1px, in the tile's shape.
  await page.evaluate(() => window.H5UI.set({ terminalActivity: { local: { 1: { t2: 'running', a1: 'accept' } } }, terminalLive: { local: { 1: ['t1'] } } }));
  for (const [id, look] of [['t2', 'run'], ['a1', 'need'], ['t1', 'open']]) await page.locator(`${tile(id)} .h5-ind[data-look="${look}"]`).waitFor(WAIT);
  assert.equal(await page.locator(`${tile('s1')} .h5-ind`).evaluate(node => node.dataset.look), 'off');
  const drawn = id => page.locator(`${tile(id)} .h5-recent-face`).evaluate(face => { const ind = face.querySelector('.h5-ind'); const s = getComputedStyle(ind); const f = face.getBoundingClientRect(); const i = ind.getBoundingClientRect(); return { edge: getComputedStyle(face).borderTopColor, line: s.borderTopWidth, pad: s.paddingTop, radius: s.borderRadius, over: [i.left - f.left, i.top - f.top] }; });
  for (const [id, line, pad] of [['t1', '1px', '0px'], ['a1', '1px', '0px'], ['t2', '0px', '1px']]) {
    const state = await drawn(id);
    assert.deepEqual([state.edge, state.radius, state.line, state.pad], ['rgba(0, 0, 0, 0)', '4px', line, pad], `${id}: the state is the border`);
    if (id !== 'a1') assert.deepEqual(state.over, [0, 0], `${id}: on the tile's edge`); // a1 breathes; the others stand still
  }
  assert.notEqual((await drawn('s1')).edge, 'rgba(0, 0, 0, 0)', 'no state: the divider\'s border');
  await shot(page, `states-${zh ? 'zh-' : ''}${viewport.width}.png`);

  // An open session's green is faded to 40% on a tile that is not current (s1), and full on the current one (t1).
  await page.evaluate(() => window.H5UI.set({ terminalLive: { local: { 1: ['t1', 's1'] } } }));
  await page.locator(`${tile('s1')} .h5-ind[data-look="open"]`).waitFor(WAIT);
  const green = id => page.locator(`${tile(id)} .h5-ind`).evaluate(node => getComputedStyle(node).borderTopColor);
  assert.equal(await green('s1'), 'rgba(102, 187, 106, 0.4)', 'open and not current: faded');
  assert.equal(await green('t1'), 'rgb(102, 187, 106)', 'open and current: full');

  // A tap switches the session and gives its input the focus; its tile comes to the front.
  await blur(page);
  await page.locator(tile('t2')).tap();
  await page.waitForFunction(() => window.H5UI.get().shownTarget?.terminalId === 't2', null, WAIT);
  await page.waitForFunction(() => document.activeElement?.id === 'h5-translate-input', null, WAIT);
  assert.deepEqual(await order(page), ['t2', 't1', 'a1', 's1'], 'the shown session first, then by use');
  assert.equal(await page.locator(tile('t2')).getAttribute('aria-current'), 'true');
  // The current tile: the focus only.
  await blur(page);
  await page.locator(tile('t2')).tap();
  await page.waitForFunction(() => document.activeElement?.id === 'h5-translate-input', null, WAIT);
  assert.equal(await shown(page), 't2');
  // The keyboard stays up over a tile's tap, and the row stands on it.
  await page.setViewportSize({ width: t.width, height: 500 });
  await page.waitForFunction(() => window.H5UI.get().softKeyboard, null, WAIT);
  await settled(page);
  assert.ok(Math.abs((await box(page, '#h5-recent-row')).bottom - 500) <= 1, 'the row is directly above the keyboard');
  assert.ok(Math.abs((await box(page, '#h5-recent-row')).height - 45) <= 1, 'no room under it over a keyboard');
  await shot(page, `keyboard-chat-${zh ? 'zh-' : ''}${viewport.width}.png`);
  await page.locator(tile('t1')).tap();
  await page.waitForFunction(() => window.H5UI.get().shownTarget?.terminalId === 't1' && document.activeElement?.id === 'h5-translate-input', null, WAIT);
  await page.setViewportSize(viewport);
  await blur(page);

  // ── A hold speaks to that session and does not switch ──
  await show(t, 't1');
  await blur(page);
  const before = sends.length;
  await hold(t, 't2');
  const listening = page.locator('#h5-recent-listening');
  await listening.waitFor(WAIT);
  const said = await listening.innerText();
  assert.match(said, /Claude/);
  assert.match(said, /SELF-TAGENT/);
  assert.match(said, zh ? /\u6b63\u5728\u542c \u00b7 0:0\d/ : /Listening \u00b7 0:0\d/);
  const listen = await box(page, '#h5-recent-listening');
  assert.ok(listen.left >= 8 && listen.right <= t.width - 8 && listen.bottom < (await box(page, '#h5-recent-row')).top, 'the box is over the row');
  await shot(page, `listening-${zh ? 'zh-' : ''}${viewport.width}.png`);
  await touch(t.cdp, 'touchEnd');
  await capsule(page, zh ? /\u5df2\u53d1\u9001\u5230 \u2063?Claude/ : 'Sent to Claude');
  assert.equal(sends.length, before + 1);
  assert.deepEqual(sends.at(-1).body, { target: '1:t2', text: SPOKEN, plain: true, wait_min: 240 }, 'exactly the spoken words');
  assert.equal(await shown(page), 't1', 'the page does not switch');
  assert.equal(await page.locator('#h5-recent-listening').count(), 0);
  await clearNotices(page);
  // A busy session.
  busy.add('1:t2');
  await hold(t, 't2');
  await touch(t.cdp, 'touchEnd');
  await capsule(page, zh ? /Claude\u2063? \u6b63\u5fd9/ : 'Claude is busy: it gets the message when it is free');
  await shot(page, `busy-${zh ? 'zh-' : ''}${viewport.width}.png`);
  busy.delete('1:t2');
  await capsule(page, zh ? /\u5df2\u53d1\u9001\u5230 \u2063?Claude/ : 'Sent to Claude');
  await clearNotices(page);
  // Sliding away cancels.
  const count = sends.length;
  const at = await hold(t, 't2');
  for (let i = 1; i <= 8; i += 1) { await touch(t.cdp, 'touchMove', { x: at.x + i * 2, y: at.y - i * 20 }); await page.waitForTimeout(16); }
  await page.locator('#h5-recent-listening[data-cancel="true"]').waitFor(WAIT);
  await touch(t.cdp, 'touchEnd');
  await page.waitForTimeout(400);
  assert.equal(sends.length, count, 'nothing is sent after a slide away');
  assert.equal(await page.evaluate(() => window.__voice.at(-1)), 'cancel');
  assert.equal(await shown(page), 't1');
  // Nothing heard.
  await page.evaluate(() => { window.__words = ''; });
  await hold(t, 't2');
  await touch(t.cdp, 'touchEnd');
  await capsule(page, zh ? '\u6ca1\u6709\u542c\u5230\u5185\u5bb9' : 'Nothing heard');
  await page.evaluate(words => { window.__words = words; }, SPOKEN);
  assert.equal(sends.length, count);
  await clearNotices(page);
  // A plain shell takes none.
  const starts = await page.evaluate(() => window.__voice.length);
  await hold(t, 's1');
  await touch(t.cdp, 'touchEnd');
  await capsule(page, zh ? '\u8bed\u97f3\u53ea\u80fd\u53d1\u7ed9 Agent \u4f1a\u8bdd' : 'Voice goes to agent sessions only');
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.__voice.length), starts, 'no recording for a shell');
  assert.equal(await shown(page), 't1', 'a hold on a shell does not switch');
  await clearNotices(page);

  // ── A terminal: the row under it, the keyboard of a tap ──
  // (The states of above are cleared: a session at a question has its floating answer keys over the page.)
  await page.evaluate(() => window.H5UI.set({ terminalActivity: {} }));
  await page.locator(tile('a1')).tap();
  await page.waitForFunction(() => window.H5UI.get().shownTarget?.terminalId === 'a1', null, WAIT);
  await page.waitForTimeout(3000);
  await settled(page);
  // The tap brought the keyboard a Claude terminal gets; it is put away here.
  await shot(page, `terminal-after-tap-${zh ? 'zh-' : ''}${viewport.width}.png`);
  await blur(page);
  await page.waitForFunction(() => !document.querySelector('#h5-osk'));
  await lastRow(t, 'terminal');
  await shot(page, `terminal-${zh ? 'zh-' : ''}${viewport.width}.png`);
  // The terminal's own keyboard stands below the row.
  await page.evaluate(() => window.H5UI.actions.rowKeyboard('terminal'));
  await page.locator('#h5-osk').waitFor(WAIT);
  await settled(page);
  const osk = await box(page, '#h5-osk-float, .h5-osk-inline');
  const rowNow = await box(page, '#h5-recent-row');
  assert.ok(Math.abs(rowNow.bottom - osk.top) <= 1, `the row is directly above the terminal keyboard (${rowNow.bottom}, ${osk.top})`);
  assert.ok(Math.abs(osk.bottom - t.height) <= 1, 'the keyboard is at the bottom edge');
  await shot(page, `terminal-keyboard-${zh ? 'zh-' : ''}${viewport.width}.png`);
  await blur(page);
  await page.waitForFunction(() => !document.querySelector('#h5-osk'));
  await lastRow(t, 'terminal again');

  // A shell's prompt row and the classic bar are covered by the same last row.
  await show(t, 's1');
  await page.waitForTimeout(1000);
  await lastRow(t, 'shell');

  // ── A swipe up on the row opens the sheet with the names ──
  await show(t, 't1');
  await blur(page);
  await page.waitForTimeout(500);
  const sheet = page.locator('.h5-switcher-sheet');
  const state = () => page.evaluate(() => [window.H5UI.get().shownTarget.terminalId, window.__voice.length, Boolean(window.H5UI.get().switcher)]);
  const quiet = await state();
  // `steps` moves of `dy` px each, `wait` ms apart, then the finger is lifted.
  const drag = async (from, { steps, dy, dx = 0, wait = 16 }) => {
    await touch(t.cdp, 'touchStart', from);
    for (let i = 1; i <= steps; i += 1) { await page.waitForTimeout(wait); await touch(t.cdp, 'touchMove', { x: from.x + dx * i, y: from.y + dy * i }); }
    await touch(t.cdp, 'touchEnd');
  };
  const opens = async what => {
    await sheet.waitFor(WAIT);
    assert.deepEqual(await state(), [quiet[0], quiet[1], true], `${what}: the sheet, no switch, no recording`);
    await page.waitForTimeout(500);
    assert.equal(await page.locator('#h5-recent-listening').count(), 0);
  };
  const shut = async () => { await page.evaluate(() => window.H5UI.actions.closeSwitcher()); await sheet.waitFor({ state: 'detached' }); };
  const nothing = async what => { await page.waitForTimeout(600); assert.deepEqual(await state(), quiet, what); };
  // A short slow drag, a drag down and a short sideways one do nothing.
  await drag(await centre(page, tile('t2')), { steps: 4, dy: -5, wait: 80 });
  await nothing('a short drag');
  await drag(await centre(page, tile('t2')), { steps: 6, dy: 3 });
  await nothing('a drag down');
  // From a tile, from the room beside the tiles, and by a short quick flick.
  await drag(await centre(page, tile('t2')), { steps: 12, dy: -10 });
  await opens('from a tile');
  await shot(page, `swipe-sheet-${zh ? 'zh-' : ''}${viewport.width}.png`);
  await page.goBack(); // Android's Back
  await sheet.waitFor({ state: 'detached' });
  const beside = await centre(page, '#h5-recent-row');
  await drag({ x: t.width - 30, y: beside.y }, { steps: 8, dy: -10 });
  await opens('beside the tiles');
  await shut();
  await drag(await centre(page, tile('a1')), { steps: 1, dy: -26, wait: 0 }); // under the threshold, but quick
  await opens('a flick');
  await shut();
  // With the keyboard up: the input lets go of the focus.
  await page.locator('#h5-translate-input').focus();
  await page.setViewportSize({ width: t.width, height: 500 });
  await page.waitForFunction(() => window.H5UI.get().softKeyboard, null, WAIT);
  await settled(page);
  await drag(await centre(page, tile('t2')), { steps: 8, dy: -10 });
  await opens('over the keyboard');
  assert.notEqual(await focused(page), 'h5-translate-input', 'the input let go');
  await page.setViewportSize(viewport);
  await shut();

  // No sheet on a swipe up from the composer; the title opens the task list.
  await show(t, 't1');
  const composer = await centre(page, '#h5-translate-input');
  await touch(t.cdp, 'touchStart', composer);
  for (let i = 1; i <= 10; i += 1) { await touch(t.cdp, 'touchMove', { x: composer.x, y: composer.y - i * 30 }); await page.waitForTimeout(16); }
  await touch(t.cdp, 'touchEnd');
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => Boolean(window.H5UI.get().switcher)), false, 'no sheet on a swipe up from the composer');
  await page.locator('#h5-title-switch').tap();
  await page.locator('#h5-tasks').waitFor(WAIT);
  assert.equal(await page.evaluate(() => Boolean(window.H5UI.get().switcher)), false);
  await page.evaluate(() => window.H5UI.actions.closeTasks());
  await page.waitForFunction(() => !document.querySelector('.MuiModal-root:not(.MuiModal-hidden)'), null, WAIT);
  // Cmd/Ctrl+J of a hardware keyboard keeps the sheet (the page's rule for a keyboard it has seen, `hasKeyboard`).
  await page.evaluate(() => window.H5UI.set({ hasKeyboard: true }));
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+j' : 'Control+Shift+J');
  await page.locator('.h5-switcher-sheet').waitFor(WAIT);
  await page.evaluate(() => window.H5UI.actions.closeSwitcher());
  await page.locator('.h5-switcher-sheet').waitFor({ state: 'detached' });

  // A long list scrolls sideways: a drag moves the row and records nothing.
  await page.setViewportSize({ width: 140, height: viewport.height });
  await settled(page);
  const recordings = await page.evaluate(() => window.__voice.length);
  const strip = '#h5-recent-row .h5-recent-strip';
  await page.locator(strip).evaluate(node => { node.scrollLeft = 0; });
  const from = await centre(page, tile('a1'));
  await touch(t.cdp, 'touchStart', from);
  for (let i = 1; i <= 10; i += 1) { await touch(t.cdp, 'touchMove', { x: from.x - i * 8, y: from.y }); await page.waitForTimeout(16); }
  await page.waitForTimeout(600);
  await touch(t.cdp, 'touchEnd');
  assert.ok(await page.locator(strip).evaluate(node => node.scrollLeft > 0), 'the row scrolls');
  assert.equal(await page.evaluate(() => window.__voice.length), recordings, 'a scroll records nothing');
  assert.equal(await page.evaluate(() => Boolean(window.H5UI.get().tasksOpen)), false, 'and opens no drawer');
  await t.context.close();
}

const order = page => page.locator('#h5-recent-row .h5-recent-tile').evaluateAll(nodes => nodes.map(n => n.dataset.terminal));
const waitOrder = (page, want) => page.waitForFunction(ids => [...document.querySelectorAll('#h5-recent-row .h5-recent-tile')].map(n => n.dataset.terminal).join() === ids, want.join(), WAIT);
// Samples the place of every tile (and of the rest of the page) once per frame from now on, until `record` is read.
async function record(page) {
  await page.evaluate(() => {
    const out = window.__frames = [];
    const start = performance.now();
    const parts = () => [...document.querySelectorAll('.h5-header, #h5-bottom, #h5-recent-row, #h5-terminal')].map(n => { const r = n.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round).join(); }).join(' ');
    const step = () => {
      const tiles = [...document.querySelectorAll('#h5-recent-row .h5-recent-tile')];
      out.push({
        at: performance.now() - start, parts: parts(),
        x: Object.fromEntries(tiles.map(n => [n.dataset.terminal, n.getBoundingClientRect().left])),
        bars: tiles.filter(n => getComputedStyle(n, '::after').height === '2px').map(n => n.dataset.terminal),
        moving: document.getAnimations().filter(a => a.id === 'h5-motion:tile-move').length,
        front: tiles.filter(n => n.hasAttribute('data-front')).map(n => n.dataset.terminal),
        backing: tiles.filter(n => n.hasAttribute('data-front')).map(n => getComputedStyle(n.querySelector('.h5-recent-face')).backgroundColor),
      });
      if (performance.now() - start < 900) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}
const recorded = async page => { await page.waitForFunction(() => window.__frames.at(-1)?.at >= 850, null, WAIT); return page.evaluate(() => window.__frames); };
// Every tile goes one way, ends where it stands now, and has arrived under 400ms after the slide began.
function smooth(frames, what, { still = false } = {}) {
  const last = frames.at(-1);
  const first = frames.findIndex(frame => frame.moving);
  assert.ok(first >= 0, `${what}: something slides`);
  const start = frames[first].at;
  const end = frames.find((frame, index) => index > first && !frame.moving);
  assert.ok(end && end.at - start < 400, `${what}: in place in under 400ms (${end && end.at - start})`);
  let largest = 0;
  for (const id of Object.keys(last.x)) {
    const path = frames.map(frame => frame.x[id]).filter(x => x !== undefined);
    const way = Math.sign(path.at(-1) - path[0]);
    for (let i = 1; i < path.length; i += 1) {
      const step = path[i] - path[i - 1];
      largest = Math.max(largest, Math.abs(step));
      if (way) assert.ok(step * way >= -0.5, `${what}: ${id} goes one way (${path.map(Math.round)})`);
    }
  }
  assert.ok(frames.every(frame => frame.bars.length === 1), `${what}: one current bar`);
  if (still) assert.equal(new Set(frames.map(frame => frame.parts)).size, 1, `${what}: nothing else moves`);
  return { duration: Math.round(end.at - start), largest: Math.round(largest) };
}

async function motion(browser, base) {
  const t = await openPage(browser, base, {});
  const { page, cdp } = t;
  const ids = ['t1', 't2', 'a1', 's1'];
  for (const id of ['s1', 'a1', 't2', 't1']) await show(t, id);
  await page.locator('#h5-recent-row').waitFor(WAIT);
  // More sessions than the four of the engine, as another device would add them.
  const extra = ['x1', 'x2', 'x3'];
  await page.evaluate(list => window.H5UI.set({ recent: [...window.H5UI.get().recent, ...list.map((id, i) => ({ sourceKey: 'local', taskId: '1', terminalId: id, title: `Extra ${i}`, agent: null }))] }), extra);
  await waitOrder(page, [...ids, ...extra]);
  await page.waitForTimeout(600);
  await blur(page);

  // A tap on the 6th tile brings it to the front (the list's own change is made here, the engine has no such session).
  await page.evaluate(() => { window.__open = window.H5UI.actions.openRow; window.H5UI.actions.openRow = (ref, row) => window.H5UI.set({ shownTarget: { sourceKey: 'local', taskId: 1, terminalId: row.id } }); });
  await record(page);
  await page.locator(tile('x2')).tap();
  await waitOrder(page, ['x2', ...ids, 'x1', 'x3']);
  const tapped = await recorded(page);
  const measured = smooth(tapped, 'tap on the 6th');
  console.log(`slide: ${measured.duration}ms, largest step ${measured.largest}px in a frame, ${tapped.filter(f => f.moving).length} frames`);
  assert.ok(tapped.some(frame => frame.front.join() === 'x2'), 'it passes over the others');
  assert.ok(tapped.flatMap(frame => frame.backing).every(color => color.startsWith('rgb(')), 'and nothing shows through it');
  assert.equal(tapped.at(-1).front.length, 0);
  assert.deepEqual(tapped.at(-1).bars, ['x2']);
  await shot(page, `front-${t.width}.png`);

  // From a scrolled row: one movement back to the start.
  await page.setViewportSize({ width: 200, height: t.height });
  await page.waitForTimeout(500);
  const strip = page.locator('#h5-recent-row .h5-recent-strip');
  await strip.evaluate(node => { node.scrollLeft = 100; });
  await page.waitForTimeout(400);
  assert.ok(await strip.evaluate(node => node.scrollLeft > 0));
  await record(page);
  await page.locator(tile('s1')).tap();
  await page.waitForFunction(() => document.querySelector('#h5-recent-row .h5-recent-tile').dataset.terminal === 's1', null, WAIT);
  smooth(await recorded(page), 'from a scrolled row');
  assert.equal(await strip.evaluate(node => node.scrollLeft), 0, 'the row is back at its start');
  // Another device, the row scrolled: the scroll stays.
  await strip.evaluate(node => { node.scrollLeft = 100; });
  await page.waitForTimeout(400);
  const scrolled = await strip.evaluate(node => node.scrollLeft);
  assert.ok(scrolled > 0);
  const reorder = () => page.evaluate(() => { const list = window.H5UI.get().recent; window.H5UI.set({ recent: [...list.slice(0, 1), ...list.slice(1).reverse()] }); });
  const before = await order(page);
  await reorder();
  await page.waitForTimeout(500);
  assert.notDeepEqual(await order(page), before);
  assert.equal(await strip.evaluate(node => node.scrollLeft), scrolled, 'the scroll stays');
  await strip.evaluate(node => { node.scrollLeft = 0; });
  await page.setViewportSize({ width: t.width, height: t.height });
  await page.waitForTimeout(500);

  // The row's own change (another device's) moves nothing else on the page.
  await page.waitForTimeout(500);
  await record(page);
  await page.evaluate(() => { const list = window.H5UI.get().recent; window.H5UI.set({ recent: [...list.slice(0, 1), ...list.slice(1).reverse()] }); });
  smooth(await recorded(page), 'another device', { still: true });

  // A new session fades in at the left of the others, one that is gone fades out; neither stays behind.
  const fading = () => page.evaluate(() => ({ kinds: document.getAnimations().map(a => a.id).filter(id => /tile-(enter|exit)/.test(id)).sort(), ghosts: document.querySelectorAll('#h5-recent-row [data-motion-ghost]').length }));
  await page.evaluate(() => { const list = window.H5UI.get().recent; window.H5UI.set({ recent: [...list.filter(e => e.terminalId !== 'x3'), { sourceKey: 'local', taskId: '1', terminalId: 'x4', title: 'New', agent: null }] }); });
  assert.deepEqual(await fading(), { kinds: ['h5-motion:tile-enter', 'h5-motion:tile-exit'], ghosts: 1 });
  await page.waitForTimeout(500);
  assert.deepEqual(await fading(), { kinds: [], ghosts: 0 });
  assert.equal(await page.locator('#h5-recent-row .h5-recent-tile').count(), 7);

  // While a finger is on the row the order waits, and is applied once after it has lifted.
  const held = await order(page);
  const at = await centre(page, tile(held[2]));
  await touch(cdp, 'touchStart', at);
  await reorder();
  await page.waitForTimeout(250);
  assert.deepEqual(await order(page), held, 'it waits under a finger');
  await touch(cdp, 'touchMove', { x: at.x, y: at.y - 30 });
  await touch(cdp, 'touchEnd');
  await page.waitForTimeout(60);
  assert.deepEqual(await order(page), held, 'about 150ms after the end');
  await page.waitForFunction(ids => [...document.querySelectorAll('#h5-recent-row .h5-recent-tile')].map(n => n.dataset.terminal).join() !== ids, held.join(), WAIT);

  // During a hold it waits, and the words go to the session the finger came down on.
  await page.evaluate(() => { window.H5UI.actions.openRow = window.__open; });
  await show(t, 't1');
  await blur(page);
  await page.waitForTimeout(500);
  const count = sends.length;
  const before2 = await order(page);
  await hold(t, 't2');
  await page.locator('#h5-recent-listening').waitFor(WAIT);
  await reorder();
  await page.waitForTimeout(300);
  assert.deepEqual(await order(page), before2, 'it waits while the words are heard');
  await touch(cdp, 'touchEnd');
  await capsule(page, 'Sent to Claude');
  assert.equal(sends.length, count + 1);
  assert.equal(sends.at(-1).body.target, '1:t2');
  await page.waitForFunction(ids => [...document.querySelectorAll('#h5-recent-row .h5-recent-tile')].map(n => n.dataset.terminal).join() !== ids, before2.join(), WAIT);
  await clearNotices(page);

  // A second tap during the slide goes to the tile seen under the finger as it came down, also when the tiles slide on before it lifts, and the row goes on
  // from where it is seen.
  await page.waitForTimeout(500);
  await page.evaluate(() => { window.H5UI.actions.openRow = (ref, row) => window.H5UI.set({ shownTarget: { sourceKey: 'local', taskId: 1, terminalId: row.id } }); });
  const now = await order(page);
  const second = await centre(page, tile(now[2]));
  await record(page);
  await page.locator(tile(now.at(-1))).tap();
  // The slide is held at set moments, so that the tile read here and the tile the finger meets are the same one however long the touch takes to arrive.
  const slideAt = ms => page.evaluate(at => {
    const moving = document.getAnimations().filter(a => a.id === 'h5-motion:tile-move');
    for (const animation of moving) { animation.pause(); animation.currentTime = at; }
    return moving.length;
  }, ms);
  const tileAt = () => page.evaluate(([x, y]) => document.elementFromPoint(x, y).closest('.h5-recent-tile')?.dataset.terminal, [second.x, second.y]);
  assert.ok(await slideAt(40), 'the first tap started a slide');
  const under = await tileAt();
  await touch(cdp, 'touchStart', second);
  await slideAt(200);
  assert.notEqual(await tileAt(), under, 'another tile has slid under the finger before it lifts');
  await page.evaluate(() => { for (const animation of document.getAnimations()) if (animation.id === 'h5-motion:tile-move') animation.play(); });
  await touch(cdp, 'touchEnd');
  await page.waitForFunction(id => window.H5UI.get().shownTarget.terminalId === id, under, WAIT);
  const twice = await recorded(page);
  for (const id of Object.keys(twice.at(-1).x)) {
    const path = twice.map(frame => frame.x[id]);
    assert.ok(path.every((x, i) => !i || Math.abs(x - path[i - 1]) < 200), `no jump for ${id} (${path.map(Math.round)})`);
  }
  assert.equal((await order(page))[0], under);

  // Reduced motion: in place at once, nothing slides.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(400);
  await record(page);
  await page.locator(tile((await order(page))[3])).tap();
  const calm = await recorded(page);
  assert.ok(calm.every(frame => !frame.moving), 'no slide');
  assert.equal(new Set(calm.map(frame => JSON.stringify(frame.x))).size, 2, 'the places change once');
  assert.equal(await page.evaluate(() => document.getAnimations().filter(a => a.id.startsWith('h5-motion:tile')).length), 0, 'nothing runs when idle');
  await t.context.close();
}

// The sheet is the row unfolded: it follows the finger out of the row and goes back into it.
async function pulls(browser, base) {
  const t = await openPage(browser, base, {});
  const { page, cdp } = t;
  for (const id of ['s1', 'a1', 't2', 't1']) await show(t, id);
  await page.locator('#h5-recent-row').waitFor(WAIT);
  await blur(page);
  await page.waitForTimeout(600);
  const own = SHOTS ? page : null;
  const save = async name => { if (own) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name) }); } };
  await save('1-at-rest.png');
  const row = await box(page, '#h5-recent-row');
  const tiles = selector => page.locator(selector).evaluateAll(nodes => nodes.map(n => { const r = n.getBoundingClientRect(); return [r.left, r.top, r.width].map(Math.round).join(); }));
  const sheetTop = async () => (await box(page, '.h5-switcher-sheet')).top;
  const opacity = selector => page.locator(selector).evaluate(node => Number(getComputedStyle(node).opacity));
  const phase = () => page.evaluate(() => document.getElementById('h5-switcher')?.getAttribute('data-phase') || null);
  const gone = () => page.waitForFunction(() => !document.getElementById('h5-switcher') && !window.H5UI.get().switcher, null, WAIT);
  const opened = () => page.waitForFunction(() => document.getElementById('h5-switcher')?.getAttribute('data-phase') === 'open', null, WAIT);
  const move = async (from, ys) => { for (const y of ys) { await touch(cdp, 'touchMove', { x: from.x, y: from.y + y }); await page.waitForTimeout(16); } };
  const up = (n, step = 10) => Array.from({ length: n }, (_, i) => -step * (i + 1));
  const lift = async () => { await page.waitForTimeout(150); await touch(cdp, 'touchEnd'); }; // a slow let-go: no flick

  // Half a drag: the first frame is the row, then the sheet's top follows the finger (from where the direction was claimed).
  const from = await centre(page, tile('t2'));
  const before = await tiles('#h5-recent-row .h5-recent-tile');
  await touch(cdp, 'touchStart', from);
  await move(from, [-10]);
  await page.locator('.h5-switcher-sheet').waitFor(WAIT);
  await page.waitForFunction(() => document.querySelector('.h5-switcher-row-copy .h5-recent-tile'), null, WAIT);
  assert.ok(Math.abs((await sheetTop()) - row.top) <= 1, `the sheet starts at the row's top (${await sheetTop()}, ${row.top})`);
  assert.deepEqual(await tiles('.h5-switcher-row-copy .h5-recent-tile'), before, 'the copy of the tiles lies on the row\'s');
  assert.equal(await opacity('.h5-switcher-row-copy'), 1);
  assert.equal(await opacity('.h5-switcher-scrim'), 0);
  await move(from, up(12).slice(1));
  assert.ok(Math.abs((await sheetTop()) - (row.top - 110)) <= 1, `it follows the finger (${await sheetTop()}, ${row.top})`);
  const half = [await opacity('.h5-switcher-row-copy'), await opacity('.h5-switcher-scrim')];
  assert.ok(half[0] < 0.5 && half[1] > 0.2 && half[1] < 0.8, `copy going, scrim coming (${half})`);
  assert.ok((await opacity('.h5-switcher-row-copy')) === 0 || (await opacity('.h5-switcher-head')) === 0, 'the copy and the header never show over each other');
  assert.equal(await phase(), 'pull');
  assert.equal(await page.evaluate(() => history.state && history.state.h5Layer || 0), 0, 'a pull is no layer yet');
  await save('2-dragging.png');
  await move(from, [-60]); // back down
  assert.ok(Math.abs((await sheetTop()) - (row.top - 50)) <= 1, 'it follows down too');
  await move(from, up(12));
  await lift();
  await opened();
  await page.waitForTimeout(300);
  const full = await box(page, '.h5-switcher-sheet');
  assert.ok(Math.abs(full.bottom - 844) <= 1 && full.top < row.top - 100, `fully open (${JSON.stringify(full)})`);
  assert.equal(await opacity('.h5-switcher-row-copy'), 0);
  assert.equal(await opacity('.h5-switcher-scrim'), 1);
  await save('3-open.png');

  // A swipe down on the sheet follows the finger and ends in the row.
  const head = await centre(page, '.h5-switcher-head h2');
  await touch(cdp, 'touchStart', head);
  await move(head, [20, 40, 60]);
  assert.ok((await sheetTop()) > full.top + 40, 'the sheet follows down');
  await move(head, [90, 120, 150, 180]);
  assert.ok((await opacity('.h5-switcher-row-copy')) > 0, 'the row comes back into it');
  await lift();
  const last = await page.evaluate(() => new Promise(resolve => {
    let top = 0;
    const step = () => { const node = document.querySelector('.h5-switcher-sheet'); if (!node) { resolve(top); return; } top = node.getBoundingClientRect().top; requestAnimationFrame(step); };
    step();
  }));
  assert.ok(Math.abs(last - row.top) <= 6, `it ends in the row, not off the screen (${last}, ${row.top})`);
  await gone();

  // A short slow drag goes back into the row and changes nothing: the focus and a keyboard that was up stay.
  await page.locator('#h5-translate-input').focus();
  await page.setViewportSize({ width: t.width, height: 500 });
  await page.waitForFunction(() => window.H5UI.get().softKeyboard, null, WAIT);
  await settled(page);
  const low = await box(page, '#h5-recent-row');
  const short = await centre(page, tile('t2'));
  await touch(cdp, 'touchStart', short);
  await move(short, [-10, -20, -30]);
  await page.locator('.h5-switcher-sheet').waitFor(WAIT);
  assert.ok(Math.abs((await sheetTop()) - (low.top - 20)) <= 1, `over a keyboard it starts at the row's place (${await sheetTop()}, ${low.top})`);
  assert.equal(await focused(page), 'h5-translate-input', 'the focus stays while it is pulled');
  await lift();
  await gone();
  assert.equal(await focused(page), 'h5-translate-input', 'and after it went back');
  assert.equal(await page.evaluate(() => window.H5UI.get().softKeyboard), true);
  // A long one over the keyboard opens, and only then the input lets go.
  const long = await centre(page, tile('t2'));
  await touch(cdp, 'touchStart', long);
  await move(long, up(12));
  assert.equal(await focused(page), 'h5-translate-input');
  await lift();
  await opened();
  assert.notEqual(await focused(page), 'h5-translate-input');
  await page.setViewportSize({ width: t.width, height: t.height });
  await page.waitForTimeout(400);

  // A tap on the scrim collapses it.
  await page.touchscreen.tap(195, 60);
  assert.equal(await phase(), 'closing', 'it collapses, it does not vanish');
  await gone();
  // Choosing a session collapses it into the row.
  await page.evaluate(() => window.H5UI.actions.openSwitcher());
  await opened();
  await page.waitForTimeout(400);
  await page.locator('#h5-switcher .h5-recent-row[data-key="local|1|t2"] .h5-recent-main').tap();
  assert.equal(await phase(), 'closing');
  await gone();
  assert.equal(await shown(page), 't2');
  await page.waitForTimeout(500);

  // A terminal: the same.
  await show(t, 'a1');
  await page.waitForTimeout(3000);
  await blur(page);
  await page.waitForFunction(() => !document.querySelector('#h5-osk'));
  await page.waitForTimeout(400);
  const term = await box(page, '#h5-recent-row');
  const at = await centre(page, tile('t1'));
  await touch(cdp, 'touchStart', at);
  await move(at, up(8));
  assert.ok(Math.abs((await sheetTop()) - (term.top - 70)) <= 1, 'in a terminal too');
  await move(at, up(12));
  await lift();
  await opened();
  await page.evaluate(() => window.H5UI.actions.closeSwitcher());
  await gone();

  // With the terminal's own keyboard up the sheet starts above it, at the row's place.
  await page.evaluate(() => window.H5UI.actions.rowKeyboard('terminal'));
  await page.locator('#h5-osk').waitFor(WAIT);
  await settled(page);
  const over = await box(page, '#h5-recent-row');
  const on = await centre(page, tile('t1'));
  await touch(cdp, 'touchStart', on);
  await move(on, up(4));
  assert.ok(Math.abs((await sheetTop()) - (over.top - 30)) <= 1, `over the terminal keyboard (${await sheetTop()}, ${over.top})`);
  assert.equal(await page.locator('#h5-osk').count(), 1, 'the keyboard is still up while it is pulled');
  await move(on, up(14));
  await lift();
  await opened();
  await page.waitForFunction(() => !document.querySelector('#h5-osk'));
  await page.waitForTimeout(300);
  assert.ok(Math.abs((await box(page, '.h5-switcher-sheet')).bottom - 844) <= 1, 'open, on the bottom edge');
  await page.evaluate(() => window.H5UI.actions.closeSwitcher());
  await gone();

  // Reduced motion: the drag still follows the finger, the let-go and the closing have no animation.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(400);
  const moving = () => page.evaluate(() => document.getAnimations().filter(a => a.id.startsWith('h5-motion:row-pull')).length);
  const still = await box(page, '#h5-recent-row');
  const calm = await centre(page, tile('t1'));
  await touch(cdp, 'touchStart', calm);
  await move(calm, up(12));
  assert.ok(Math.abs((await sheetTop()) - (still.top - 110)) <= 1, 'it follows the finger');
  await lift();
  await opened();
  assert.equal(await moving(), 0, 'no animation on the let-go');
  await page.evaluate(() => window.H5UI.actions.closeSwitcher());
  await gone();
  await t.context.close();
}

async function computer(browser, base) {
  const t = await openPage(browser, base, { wide: true });
  const { page } = t;
  // The Recent button stands in the classic bar's row (with the input row over the prompt it is in that row's menu).
  await page.evaluate(() => localStorage.setItem('h5-input-block', 'off'));
  await page.reload();
  await page.locator('#h5-tasks').waitFor({ state: 'attached' }).catch(() => {});
  await show(t, 's1');
  await show(t, 'a1');
  assert.equal(await page.locator('#h5-recent-row').count(), 0, 'no row with a pointer');
  await page.locator('#h5-cycle').click();
  await page.locator('.h5-switcher-sheet').waitFor(WAIT);
  await page.keyboard.press('Escape');
  await page.locator('.h5-switcher-sheet').waitFor({ state: 'detached' });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+j' : 'Control+Shift+J');
  await page.locator('.h5-switcher-sheet').waitFor(WAIT);
  await page.keyboard.press('Escape');
  await show(t, 't1');
  // A chat's "+" is the file picker, with no menu ("Recent sessions" of the input row's right click menu: scripts/test-h5-chat-row-browser.cjs).
  const chosen = page.waitForEvent('filechooser', WAIT);
  await page.locator('#h5-chat-plus').click();
  await chosen;
  assert.equal(await page.locator('#h5-chat-plus-menu').count(), 0);
  await t.context.close();
}

(async () => {
  const engine = createEngine();
  const server = await new Promise(resolve => { const s = engine.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    await phone(browser, base, { zh: false, viewport: { width: 390, height: 844 } });
    console.log('recent row, 390x844 English: ok');
    await phone(browser, base, { zh: true, viewport: { width: 390, height: 844 } });
    console.log('recent row, 390x844 Chinese: ok');
    await motion(browser, base);
    await pulls(browser, base);
    console.log('recent row, motion: ok');
    await computer(browser, base);
    console.log('recent row, computer: ok');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.closeAllConnections?.();
    server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
