// The bottom of a Claude chat: the input box and the two rows under it ("The input box and the rows under it" in docs/design/claude-chat-page.md), in
// real headless Chromium against a stand-in engine with the `/chat` routes of test-support/claude-chat-fixtures.js. Claude is never started.
// - the geometry at 390 and 320px (touch), on a computer and on a narrow one, in English and Chinese: the box as wide as the reading column, the draft's
//   first letter and the rows' first words on the answer's text, the folder under the end of the person's message, the rows outside the box, the box's
//   height and growth, the fonts, the tap areas;
// - typing and sending (translated; the arrow held for half a second: a new line), a long draft that grows upward, Stop while Claude works, a request card
//   on the box, images in the box, the model, mode and limit of the rows;
// - the two rows: one row at rest, the draft over the controls with the focus or a draft, "+" at the left, nothing shifting sideways while typing,
//   reduced motion, the conversation staying over the box;
// - "+" opens the file picker at once; a computer's right click keeps the dense menu of tools; the header's More menu has the chat's own rows;
// - a pull up on the box and on the rows opens nothing; the microphone held and released sends as spoken;
// - the rows of the sub-agents under them ("Background task rows" there): shells and monitors only counted, the alignment, five and "+2 more", what gives way at
//   320px, a press opens the panel on its task, an ended task's row goes, none while a phone's keyboard is up, the conversation does not jump;
// - a command's progress: the percentage in the second row, the bar, its line and the failed files in the panel, "no update", the finished result;
// - the switch "Input line over the prompt" off brings the classic composer and its status line back, and on again the box.
// SCREENSHOTS=<dir> saves the pictures.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { settled } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');
const kit = require('./h5-input-row-kit.cjs');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chat-row-'));
kit.useOrigin('http://localhost:4603');
const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 10000 };
const CWD = '/work/fix-login';
// The theme's `inputRow`: the model and the plan's usage, the effort, the rows' text, a warning (and the auto mode), the background tasks. PAGE_FONT: the theme's.
const [YELLOW, LIGHT, DIM, WARNING, CYAN] = ['rgb(255, 183, 77)', 'rgb(238, 238, 238)', 'rgb(153, 153, 153)', 'rgb(255, 167, 38)', 'rgb(41, 182, 246)'];
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const { near } = kit;

function createEngine() {
  const chat = fx.createChatStub({ history: fx.historyMessages(CWD), info: { ...fx.INFO, cwd: CWD } });
  const state = { translations: [] };
  const terminals = ['Claude 1', 'Claude 2'].map((title, i) => ({ terminal_id: `t${i + 1}`, title, agent: 'claude', ui: 'chat', session_id: `sess-${i + 1}`, work_dir: CWD }));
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
  app.post('/api/translate', express.json(), (req, res) => { state.translations.push(req.body.text); res.json({ text: 'Translated text', translated: true }); });
  app.get('/api/translate/config', (req, res) => res.json({ enabled: true, hasApiKey: true, review_before_send: false }));
  app.all('/api/speech/token', (req, res) => res.json({ url: 'wss://speech.example/ws', token: 't', model: 'm' }));
  for (const id of ['t1', 't2']) chat.mount(app, `/api/tasks/1/terminals/${id}/chat`, express);
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  const reset = (extra = {}) => Object.assign(chat, { history: fx.historyMessages(CWD), events: [], pending: [], queue: [], todos: [], tasks: [], usage: null, calls: [], state: 'idle', turnStartedAt: null, info: { ...fx.INFO, cwd: CWD, branch: 'main' }, ...extra });
  return { app, chat, state, reset };
}
const calls = (engine, suffix) => engine.chat.calls.filter(call => call.method === 'POST' && call.path.endsWith(suffix));
const setInfo = (engine, change) => { Object.assign(engine.chat.info, change); engine.chat.push({ type: 'info', info: engine.chat.info }); };
async function until(check, message, timeout = 10000) {
  const end = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out: ${message}`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}
const pages = [];
const shot = async (page, name) => { if (SHOTS) { await settled(page); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };

async function openPage(browser, base, { width, height, touch = false, zh = false, storage = {}, usage = null }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: SHOTS ? (touch ? 3 : 2) : 1, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(zh ? { locale: 'zh-CN' } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // Keeps the file chooser intercepted for the page's whole life: switched on only by `waitForEvent`, it can lose the race with the key press that follows,
  // and the chooser then opens unseen ("+" pressed with Enter).
  page.on('filechooser', () => {});
  pages.push(page);
  await context.addInitScript(saved => {
    if (window !== window.top) return;
    if (!sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      for (const [key, value] of Object.entries(saved)) localStorage.setItem(key, value);
    }
    // The speech service: it answers "started", and the last words when it is asked to finish.
    const Real = window.WebSocket;
    window.WebSocket = class extends EventTarget {
      constructor(url, protocols) {
        super();
        if (!String(url).includes('speech.example')) return new Real(url, protocols); // eslint-disable-line no-constructor-return
        this.url = url; this.readyState = 0;
        (window.speech ||= []).push(this);
        setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0);
      }
      send(data) {
        const reply = (event, wait) => setTimeout(() => this.onmessage?.({ data: JSON.stringify(event) }), wait);
        if (typeof data !== 'string') return;
        if (data.includes('run-task')) reply({ header: { event: 'task-started' } }, 20);
        if (data.includes('finish-task')) {
          reply({ header: { event: 'result-generated' }, payload: { output: { sentence: { text: window.lastWords, sentence_id: 1, sentence_end: true } } } }, 100);
          reply({ header: { event: 'task-finished' } }, 120);
        }
      }
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1; window.WebSocket.CONNECTING = 0;
  }, { ...(zh ? { 'ta-lang': 'zh' } : {}), ...storage });
  // The plan's usage, when a check needs it known: the reading of the engine's agents (`used` percent of the closest window).
  if (usage !== null) {
    const windows = [{ id: '5h', label: '5h', usedPercent: usage, resetsAt: Date.now() + 3 * 3600000 }];
    const body = { engine: { instance_id: 'x', name: 'T01' }, agents: [{ agent: 'claude', state: 'ok', account: 'aaaaaaaaaaaa', read_at: Date.now(), windows }] };
    await page.route('**/api/agent-usage**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) }));
  }
  await page.goto(`${base}/h5?openTerminal=local:1:t1`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().shownTarget?.terminalId === 't1' && window.H5UI.get().chat, null, WAIT);
  await page.locator('#h5-terminal .h5-chat-root').waitFor(WAIT);
  await settled(page);
  return { context, page, errors, touch, press: locator => (touch ? locator.tap() : locator.click()) };
}
const rowOn = page => page.waitForFunction(() => document.getElementById('h5-bottom')?.getAttribute('data-block') === 'chat' && document.querySelector('#h5-chat-footer .h5-chat-footer-info'), null, WAIT);
// The history is drawn too: the geometry is measured against its answer and the person's message.
const said = page => page.waitForFunction(() => document.querySelector('.h5-chat-md') && document.querySelector('.h5-chat-bubble') && document.querySelector('.h5-chat-model-name'), null, WAIT);
const rect = kit.rect;

// Where the box, the conversation and the rows are.
const geometryOf = page => page.evaluate(() => {
  const r = node => { const b = node.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; };
  const one = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];
  const input = one('#h5-translate-input');
  const is = getComputedStyle(input);
  const rows = all('.h5-chat-footer-info, .h5-chat-footer-mode').map(node => { const s = getComputedStyle(node); return { ...r(node), font: s.fontFamily, size: s.fontSize, color: s.color, over: node.scrollWidth - node.clientWidth }; });
  const parts = all('.h5-chat-footer-info > [data-part]').map(node => ({ name: node.dataset.part, ...r(node) })).filter(part => part.width > 0);
  const card = one('#h5-bottom .h5-composer');
  return {
    window: { width: innerWidth, height: innerHeight }, bar: r(one('#h5-bottom')), area: r(one('#h5-terminal')), box: r(card),
    column: r(one('.h5-chat-scroll [data-rows]')), answer: r(all('.h5-chat-md').at(-1)).left, message: r(all('.h5-chat-bubble').at(-1)).right,
    text: r(input).left + parseFloat(is.paddingLeft), field: r(input), font: is.fontFamily, size: is.fontSize, line: getComputedStyle(one('#h5-translate-input')).lineHeight, color: is.color, caret: is.caretColor, hint: getComputedStyle(input, '::placeholder').color,
    words: input.placeholder, fits: input.scrollWidth <= input.clientWidth + 1, page: getComputedStyle(document.body).fontFamily,
    rows, parts, model: r(one('.h5-chat-model-name')).left, mode: r(one('.h5-chat-mode-words')).left,
    prompts: all('#h5-chat-prompt').length, inBox: card.querySelectorAll('#h5-chat-selector, #h5-chat-mode, #h5-chat-footer').length,
  };
});

async function geometry(page, view, name) {
  const g = await geometryOf(page);
  const what = `${name}: ${JSON.stringify(g)}`;
  const touch = Boolean(view.touch);
  assert.equal(g.prompts, 0, `no mark in a chat's box, ${what}`);
  assert.equal(g.inBox, 0, `the model and the mode are not in the box, ${what}`);
  // The field paints no surface: its square corners would show past the box's rounded ones.
  assert.equal(await page.locator('#h5-translate').evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)', `the field is see-through, ${what}`);
  near(g.box.height, touch ? 38 : 44, 1, `one line, ${what}`);
  // The box is the reading column, with a small margin on a narrow session area.
  const side = touch ? 12 : 8;
  near(g.box.width, Math.min(g.column.width, g.bar.width - 2 * side), 1, `as wide as the column, ${what}`);
  if (g.bar.width >= 760 + 2 * side) { near(g.box.left, g.column.left, 1, `left edge, ${what}`); near(g.box.right, g.column.right, 1, `right edge, ${what}`); }
  // To touch the box's border is on the conversation's line, 12px from the edge, and the draft starts 12px inside it.
  if (touch) { near(g.answer, 12, 1, `the answer 12px from the edge, ${what}`); near(g.box.left, 12, 1, `the box's left border, ${what}`); near(g.box.right, view.width - 12, 1, `the box's right border, ${what}`); near(g.message, view.width - 12, 1, `the message block, ${what}`); near(g.text, 24, 1, `the draft 12px inside the box, ${what}`); }
  else near(g.text, g.answer, 1, `the draft on the answer's text, ${what}`);
  near(g.model, g.answer, 1, `the model's line on the answer's text, ${what}`);
  near(g.mode, g.answer, 1, `the mode's line on the answer's text, ${what}`);
  near(g.parts.at(-1).right, g.message, 1, `the folder ends with the message block, ${what}`);
  for (const row of g.rows) {
    assert.ok(row.top >= g.box.bottom - 0.5, `the rows are under the box, ${what}`);
    near(row.height, touch ? 20 : 18, 0.6, `the row's height, ${what}`);
    assert.deepEqual([row.font, row.size], [g.page, '12px'], `the page's font at 12px, ${what}`);
    assert.ok(row.over <= 1, `it fits, ${what}`);
  }
  near(g.rows[1].top - g.rows[0].top, touch ? 20 : 18, 1, `two rows, ${what}`);
  near(g.rows[0].top - g.box.bottom, touch ? 8 : 6, 1, `the gap under the box, ${what}`);
  assert.deepEqual([g.font, g.size, g.line, g.caret], [g.page, touch ? '12px' : '13px', touch ? '18px' : '20px', g.color], `the chat's typography and caret, ${what}`);
  assert.ok(g.fits, `the hint fits, ${what}`);
  g.parts.forEach((part, i) => assert.ok(part.left >= -0.5 && part.right <= view.width + 0.5 && (!i || part.left >= g.parts[i - 1].right - 0.5), `in a row, ${what}`));
  assert.ok(g.parts[0].name === 'model' && g.parts.some(part => part.name === 'folder'), `the model first, ${what}`);
  assert.ok(g.bar.bottom <= g.window.height + 0.5 && Math.abs(g.area.bottom - g.bar.top) < 1.5, `the conversation ends at the bottom area, ${what}`);
  return g;
}

// How far a control is reached from its middle, by hit testing.
const reach = (page, selector) => page.locator(selector).evaluate(node => {
  const b = node.getBoundingClientRect();
  const [x, y] = [b.left + b.width / 2, b.top + b.height / 2];
  const own = (px, py) => { const at = document.elementFromPoint(px, py); return Boolean(at) && node.contains(at); };
  const run = (dx, dy) => { let n = 0; while (n < 60 && own(x + dx * n, y + dy * n)) n += 1; return n; };
  return { middle: own(x, y), width: run(-1, 0) + run(1, 0) - 1, height: run(0, -1) + run(0, 1) - 1 };
});

// What the bottom area looks like: every element's place and paint, to see that opening a menu changes none but the words that were pressed.
const bottomLook = page => page.evaluate(() => [...document.querySelectorAll('#h5-bottom *')].filter(node => !node.closest('#h5-chat-selector, .MuiTouchRipple-root') && node.getClientRects().length && !node.closest('fieldset')).map(node => {
  const b = node.getBoundingClientRect();
  const s = getComputedStyle(node);
  // A border that is not drawn has no colour; MUI's `Mui-focused` class says nothing about the look.
  return [node.id || node.tagName, Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height), s.backgroundColor, s.opacity, parseFloat(s.borderTopWidth) && s.borderTopStyle !== 'none' ? s.borderTopColor : ''];
}));
// The animations running in the bottom area outside the pressed words (the spinner of a running turn goes on anyway).
const bottomMoves = page => page.evaluate(() => document.getAnimations().filter(a => a.playState === 'running' && a.effect?.target?.closest?.('#h5-bottom') && !a.effect.target.closest('#h5-chat-selector, .MuiCircularProgress-root')).map(a => a.effect.target.getAttribute('class')));

// The model's menu: opening it colours and moves nothing else; a model, then an effort, leave it open; Done, a press elsewhere and Escape close it.
async function modelMenuStays(t, engine, view, name) {
  const { page, touch } = t;
  const chip = page.locator('#h5-chat-selector');
  const menu = page.locator('#h5-chat-settings');
  const gone = () => menu.waitFor({ state: 'detached', ...WAIT });
  const open = async () => { await t.press(chip); await page.locator('#h5-chat-settings #h5-chat-effort').waitFor(WAIT); await settled(page); };
  // The draft has the focus: the box is two rows, and stays so.
  await page.locator('#h5-translate-input').click();
  await rowsAre(page, true);
  await page.mouse.move(2, 2);
  await settled(page);
  const before = await bottomLook(page);
  await shot(page, `${name}-model-closed`);
  if (!touch) { // held down: the press effect stays in the words' own box
    const at = await rect(page, '#h5-chat-selector');
    await page.mouse.move(at.left + 10, (at.top + at.bottom) / 2);
    await page.mouse.down();
    await chip.locator('.MuiTouchRipple-root').waitFor({ state: 'attached', ...WAIT });
    const spread = await chip.evaluate(node => { const a = node.getBoundingClientRect(); const b = node.querySelector('.MuiTouchRipple-root').getBoundingClientRect(); return [b.width - a.width, b.height - a.height, b.left - a.left, b.top - a.top]; });
    assert.ok(spread.every(value => Math.abs(value) < 1.5), `${name}: the ripple is the words' own ${spread}`);
    assert.deepEqual(await bottomMoves(page), [], `${name}: nothing else animates on the press`);
    await page.mouse.up();
  } else await t.press(chip);
  await page.locator('#h5-chat-settings #h5-chat-effort').waitFor(WAIT);
  assert.deepEqual(await bottomMoves(page), [], `${name}: nothing else animates on opening`);
  await settled(page);
  await page.mouse.move(2, 2);
  assert.deepEqual(await bottomLook(page), before, `${name}: opening changes nothing under the box`);
  await shot(page, `${name}-model-menu`);
  const foot = await rect(page, '#h5-chat-model-done');
  assert.ok(foot.bottom <= view.height && (!touch || foot.height >= 44), `${name}: Done ${JSON.stringify(foot)}`);
  assert.equal(await page.locator('#h5-chat-model-done').getAttribute('title'), view.zh ? '\u5b8c\u6210' : 'Done', name);
  // A model, and the menu stays with the check on it; then an effort.
  await t.press(page.locator('#h5-chat-settings [data-model="claude-opus-5-6"]'));
  await until(() => calls(engine, '/settings').some(call => call.body.model === 'claude-opus-5-6'), 'the model');
  await page.locator('#h5-chat-settings [data-model="claude-opus-5-6"][aria-checked="true"]').waitFor(WAIT);
  await t.press(page.locator('#h5-chat-effort'));
  await t.press(page.locator('#h5-chat-submenu [data-effort="high"]'));
  await until(() => calls(engine, '/settings').some(call => call.body.effort === 'high'), 'the effort');
  await page.locator('#h5-chat-submenu [data-effort="high"][aria-checked="true"]').waitFor(WAIT);
  assert.equal(await menu.count(), 1, `${name}: still open`);
  await settled(page);
  await shot(page, `${name}-model-chosen`);
  await t.press(page.locator('#h5-chat-model-done'));
  await gone();
  await page.locator('#h5-chat-submenu').waitFor({ state: 'detached', ...WAIT });
  if (!touch) await rowsAre(page, true);
  // A press elsewhere, and Escape.
  await open();
  if (touch) await page.touchscreen.tap(20, 20); else await page.mouse.click(view.width - 20, 80);
  await gone();
  await open();
  await page.keyboard.press('Escape');
  await gone();
  setInfo(engine, { effort: 'medium' });
  await page.locator('#h5-chat-selector', { hasText: view.zh ? '\u4e2d' : 'Medium' }).waitFor(WAIT);
}

async function look(browser, base, engine, view) {
  const { width, touch, zh } = view;
  const name = `${touch ? `phone-${width}` : width < 1200 ? 'computer-narrow' : 'computer'}${zh ? '-zh' : ''}`;
  engine.reset();
  const t = await openPage(browser, base, view);
  const { page } = t;
  await rowOn(page);
  await said(page);
  await page.mouse.move(2, 200);
  await page.evaluate(() => document.activeElement.blur());
  await settled(page);
  const g = await geometry(page, view, name);
  if (zh) assert.match(g.words, /[\u4e00-\u9fff]/, name); else assert.match(g.words, /^(Hold Send: new line|Enter sends, (Option|Alt)\+Enter translates)$/, name);
  // The model's line: bold, in the warm yellow of the theme, the effort lighter; the mode in Claude Code's words, dim.
  const words = await page.evaluate(() => { const of = selector => { const node = document.querySelector(selector); const s = getComputedStyle(node); return [node.textContent, s.color, s.fontWeight]; }; return { name: of('.h5-chat-model-name'), effort: of('.h5-chat-model-effort'), mode: of('#h5-chat-mode') }; });
  assert.deepEqual(words, { name: ['Sonnet 5.6', YELLOW, '700'], effort: [zh ? ' \u4e2d' : ' Medium', LIGHT, '700'], mode: [zh ? '\u2016 \u624b\u52a8\u6a21\u5f0f' : '\u2016 manual mode on', DIM, '400'] }, name);
  assert.equal(await page.locator('.h5-chat-statusrow, #h5-chat-plus').count(), 0, `${name}: the classic composer's line and plus are gone`);
  await shot(page, `${name}-idle`);

  // An empty part of the box gives the focus and nothing else.
  const card = await rect(page, '#h5-bottom .h5-composer');
  const empty = { x: card.left + 4, y: (card.top + card.bottom) / 2 };
  if (touch) await page.touchscreen.tap(empty.x, empty.y); else await page.mouse.click(empty.x, empty.y);
  await until(() => page.evaluate(() => document.activeElement.id === 'h5-translate-input'), 'the focus in the field');
  await rowsAre(page, true);
  await settled(page);

  // A long draft grows upward, 20px a line (18px to touch); the rows under it stay.
  const input = page.locator('#h5-translate-input');
  const under = async () => (await rect(page, '.h5-chat-footer-info')).top;
  const before = { under: await under(), box: await rect(page, '#h5-bottom .h5-composer') };
  await input.fill(zh ? '\u518d\u770b\u4e00\u4e0b\u3002\n\u8fd8\u662f\u592a\u9ad8\u3002\n\u6539\u6210\u4e00\u884c\u3002' : 'Look once more.\nToo tall still.\nMake it one line.');
  await until(async () => (await rect(page, '#h5-bottom .h5-composer')).height > before.box.height + 30, `${name}: it grows`);
  await settled(page);
  const grown = { box: await rect(page, '#h5-bottom .h5-composer'), area: await rect(page, '#h5-terminal'), bar: await rect(page, '#h5-bottom'), end: await rect(page, '#h5-line-mic') };
  near(grown.box.height, before.box.height + (touch ? 36 : 40), 1.5, `${name}: three lines`);
  near(grown.box.bottom, before.box.bottom, 1, `${name}: upward`);
  near(await under(), before.under, 1, `${name}: the rows stay`);
  near(grown.box.bottom - grown.end.bottom, touch ? 1 : 8, 1.5, `${name}: the controls on the last line`);
  assert.ok(grown.area.bottom <= grown.bar.top + 1, `${name}: the conversation stays above`);
  await shot(page, `${name}-draft`);
  await input.fill(Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n'));
  await settled(page);
  const most = await rect(page, '#h5-bottom .h5-composer');
  assert.ok(most.height <= (view.height / 2) + 54 && (await rect(page, '#h5-bottom')).bottom <= view.height + 0.5, `${name}: at most a part of the page (${most.height})`);
  await input.fill('');
  await until(async () => Math.abs((await rect(page, '#h5-bottom .h5-composer')).height - before.box.height) < 1, `${name}: one line again`);

  // Claude works: Stop at the row's end, what goes on in the second footer row, the limit in its colour in the model's line.
  engine.chat.setState('running');
  engine.chat.push({ type: 'user', id: 'u1', text: 'Look again.', images: 0, source: 'page' });
  await page.locator('#h5-chat-stop').waitFor(WAIT);
  await page.locator('.h5-chat-footer-mode .h5-chat-status[data-state="running"]').waitFor(WAIT);
  engine.chat.push({ type: 'sdk', message: { type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', utilization: 0.83 } } });
  await page.locator('.h5-chat-footer-info .h5-chat-limit', { hasText: '83%' }).waitFor(WAIT);
  assert.equal(await page.locator('.h5-chat-limit').count(), 1, `${name}: the limit is said once at the bottom`);
  assert.match(await page.locator('#h5-chat-selector').textContent(), zh ? /^Sonnet 5\.6 \u4e2d \u2022 .*83%$/ : /^Sonnet 5\.6 Medium \u2022 Limit 83%$/, `${name}: the model's line`);
  assert.equal(await page.locator('.h5-chat-limit').evaluate(node => getComputedStyle(node).color), WARNING, `${name}: the limit in the warning colour`);
  // Background tasks: counted after the mode in their colour, a press opens the panel.
  const task = id => ({ id, tool_use_id: null, type: 'local_bash', description: `npm run ${id}`, status: 'running', background: true, started_at: Date.now() - 5000, ended_at: null, summary: null });
  engine.chat.tasks = [task('watch'), task('serve'), task('docs')];
  engine.chat.push({ type: 'tasks', tasks: engine.chat.tasks });
  setInfo(engine, { permission_mode: 'auto' });
  const tasks = page.locator('#h5-chat-tasks[data-count="3"]');
  await tasks.waitFor(WAIT);
  await page.locator('#h5-chat-mode[data-mode="auto"]').waitFor(WAIT);
  assert.equal(await tasks.textContent(), '3 shells');
  assert.equal(await tasks.getAttribute('aria-label'), zh ? '3 \u4e2a\u540e\u53f0\u4efb\u52a1\uff1a3 shells' : '3 background tasks: 3 shells');
  assert.equal(await tasks.getAttribute('title'), await tasks.getAttribute('aria-label'));
  assert.match(await page.locator('.h5-chat-footer-mode').textContent(), zh ? /^\u25b8\u25b8 \u81ea\u52a8\u6a21\u5f0f \u00b7 3 shells/ : /^\u25b8\u25b8 auto mode on \u00b7 3 shells \u00b7 /, `${name}: the order of the second row`);
  assert.deepEqual([await tasks.evaluate(node => getComputedStyle(node).color), await page.locator('#h5-chat-mode').evaluate(node => getComputedStyle(node).color)], [CYAN, WARNING], `${name}: the colours of the tasks and of the auto mode`);
  await settled(page);
  await shot(page, `${name}-tasks`);
  await t.press(tasks);
  await page.locator('#h5-chat-panel .h5-chat-panel-head').first().waitFor(WAIT);
  await settled(page);
  if (touch) await page.touchscreen.tap(20, 200); else await page.locator('#h5-chat-panel-close').click();
  await page.locator('#h5-chat-panel').waitFor({ state: 'detached', ...WAIT });
  await settled(page);
  const working = await geometryOf(page);
  assert.ok(working.rows.every(row => row.over <= 1 && Math.abs(row.height - (touch ? 20 : 18)) < 0.6 && row.right <= width + 0.5), `${name}: working near the limit fits ${JSON.stringify(working)}`);
  // The longest mode while working: both rows still fit, nothing wraps or runs over the edge.
  setInfo(engine, { permission_mode: 'bypassPermissions', allow_bypass: true });
  await page.locator('#h5-chat-mode[data-mode="bypassPermissions"]').waitFor(WAIT);
  await settled(page);
  const full = await geometryOf(page);
  assert.ok(await tasks.evaluate(node => {
    // The words, not the button's scroll width: a short count has a tap area wider than its words.
    const box = node.getBoundingClientRect();
    const words = node.firstElementChild.getBoundingClientRect();
    return box.right <= innerWidth && words.width <= box.width + 1;
  }), `${name}: the count of the tasks stays whole`);
  assert.ok(full.rows.every(row => row.over <= 1 && Math.abs(row.height - (touch ? 20 : 18)) < 0.6 && row.right <= width + 0.5), `${name}: the longest mode fits ${JSON.stringify(full)}`);
  await shot(page, `${name}-bypass`);
  setInfo(engine, { permission_mode: 'default' });
  engine.chat.tasks = [];
  engine.chat.push({ type: 'tasks', tasks: [] });
  await page.locator('#h5-chat-tasks').waitFor({ state: 'detached', ...WAIT });
  const [stop, mic] = [await rect(page, '#h5-chat-stop'), await rect(page, '#h5-line-mic')];
  assert.ok(stop.left > width / 2 && stop.right <= width + 0.5 && Math.abs((stop.top + stop.bottom) / 2 - (mic.top + mic.bottom) / 2) <= 1, `${name}: Stop at the row's end ${JSON.stringify(stop)}`);
  await shot(page, `${name}-working`);
  await t.press(page.locator('#h5-chat-stop'));
  await until(() => calls(engine, '/interrupt').length === 1, 'interrupt');
  assert.equal(await page.locator('#h5-chat-stop').getAttribute('aria-label'), await page.locator('#h5-chat-stop').getAttribute('title'));

  // A request card stands on the box.
  engine.chat.setState('waiting');
  engine.chat.ask(fx.PERMISSION);
  await page.locator('.h5-chat-request').waitFor(WAIT);
  await settled(page);
  const [request, on] = [await rect(page, '.h5-chat-request'), await rect(page, '#h5-bottom .h5-composer')];
  near(request.bottom, on.top, 1, `${name}: the card stands on the box`);
  await shot(page, `${name}-request`);
  await t.press(page.locator('.h5-chat-allow'));
  await page.locator('.h5-chat-request').waitFor({ state: 'detached', ...WAIT });
  engine.chat.setState('idle');

  // A finger: "+", the microphone and the send mark have 44 x 44px; the rows' controls at least 44px of width, their rows being close over each other.
  if (touch) {
    await input.fill('look');
    await page.locator('#h5-translate-send[data-shown]').waitFor(WAIT);
    await settled(page);
    const reached = {};
    for (const selector of ['#h5-line-tools', '#h5-line-mic', '#h5-translate-send', '#h5-chat-mode', '#h5-chat-selector']) reached[selector] = await reach(page, selector);
    if (view.report) console.log(`# ${name}: reach of the bottom's controls ${JSON.stringify(reached)}`);
    for (const [selector, r] of Object.entries(reached)) {
      const own = !selector.startsWith('#h5-chat');
      assert.ok(r.middle && r.width >= 43 && r.height >= (own ? 43 : 20), `${name}: ${selector} ${JSON.stringify(r)}`);
    }
    await input.fill('');
  }
  // The model's menu and the mode's from the footer.
  await modelMenuStays(t, engine, view, name);
  await page.locator('#h5-chat-selector', { hasText: 'Opus 5.6' }).waitFor(WAIT);
  await t.press(page.locator('#h5-chat-mode'));
  await page.locator('#h5-chat-mode-menu [data-mode="acceptEdits"]').waitFor(WAIT);
  await settled(page);
  await t.press(page.locator('#h5-chat-mode-menu [data-mode="acceptEdits"]'));
  await until(() => calls(engine, '/settings').some(call => call.body.permission_mode === 'acceptEdits'), 'the mode');
  await page.locator('#h5-chat-mode', { hasText: '\u25b8\u25b8' }).waitFor(WAIT);
  await page.locator('#h5-chat-mode-menu').waitFor({ state: 'detached', ...WAIT });

  // "+": one press opens the file picker, with no menu and no window in between; the focus and the draft stay.
  const tools = page.locator('#h5-line-tools');
  await tools.waitFor(WAIT);
  assert.equal(await tools.getAttribute('aria-label'), zh ? '\u4e0a\u4f20\u56fe\u7247\u6216\u6587\u4ef6' : 'Upload image or file', name);
  await input.fill('');
  await input.click();
  await input.pressSequentially('keep me');
  const chooser = page.waitForEvent('filechooser', WAIT);
  await t.press(tools);
  const picker = await chooser;
  assert.ok(picker.isMultiple(), `${name}: several files at once`);
  assert.equal(await page.locator('#h5-float-keys').count() + await page.locator('#h5-chat-plus-menu:not(.MuiModal-hidden)').count(), 0, `${name}: no menu and no window`);
  await picker.setFiles(['one.png', 'two.png'].map(file => ({ name: file, mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') })));
  await until(async () => (await page.locator('#h5-chat-images .h5-chat-image').count()) === 2, `${name}: thumbnails`);
  await settled(page);
  assert.deepEqual(await page.evaluate(() => [document.activeElement.id, document.getElementById('h5-translate-input').value]), ['h5-translate-input', 'keep me'], `${name}: the focus and the draft stay`);
  const [pictures, form, holder] = [await rect(page, '#h5-chat-images'), await rect(page, '#h5-translate'), await rect(page, '#h5-bottom .h5-composer')];
  assert.ok(pictures.top >= holder.top && pictures.bottom <= form.top + 0.5 && pictures.left >= holder.left && pictures.right <= holder.right, `${name}: the pictures are in the box, over the text`);
  near((await rect(page, '#h5-translate .h5-translate-input')).height, touch ? 36 : 28, 1, `${name}: the line keeps its height`);
  near(form.height, touch ? 76 : 58, 1, `${name}: images make it two rows`);
  near((await rect(page, '#h5-chat-images .h5-chat-image')).left, (await geometryOf(page)).text, 1.5, `${name}: the pictures start at the text`);
  await shot(page, `${name}-images`);
  await input.fill('');
  if (!touch) { // the plus is a control of its own for the keyboard too
    await tools.focus();
    const again = page.waitForEvent('filechooser', WAIT);
    await page.keyboard.press('Enter');
    await again;
  }

  // With a pointer a right click on the box keeps its menu of tools.
  if (!touch) {
    const menu = page.locator('#h5-chat-plus-menu .MuiMenu-paper');
    const items = ['h5-chat-add-image', 'h5-chat-commands', 'h5-chat-add-commands', 'h5-chat-add-docs', 'h5-chat-add-recent', 'h5-attention', 'h5-translate-button', 'h5-line-voice'];
    const at = await rect(page, '#h5-translate');
    await page.mouse.click(at.left + 200, (at.top + at.bottom) / 2, { button: 'right' });
    for (const id of items) await page.locator(`#${id}`).waitFor(WAIT);
    await settled(page);
    const opened = await menu.boundingBox();
    assert.ok(opened.y >= 0 && opened.y + opened.height <= view.height && opened.x >= 0 && opened.x + opened.width <= width, `${name}: the menu is on the page`);
    near((await page.locator('#h5-chat-add-docs').boundingBox()).height, 30, 1, 'dense rows');
    await shot(page, `${name}-tools`);
    await page.keyboard.press('Escape');
    await page.locator('#h5-chat-add-docs').waitFor({ state: 'hidden', ...WAIT });
  }
  // The header's More menu has the chat's own rows.
  await t.press(page.locator('#h5-header-more'));
  await page.locator('#h5-more-chat-docs').waitFor(WAIT);
  assert.equal(await page.locator('#h5-more-chat-terminal').count(), view.width < 600 ? 1 : 0, `${name}: the switch, on a phone`);
  assert.match(await page.locator('#h5-header-more-menu .h5-chat-context-line').textContent(), zh ? /\u4e0a\u4e0b\u6587/ : /Context/);
  assert.equal(await page.locator('#h5-more-chat-model, #h5-more-chat-mode, #h5-more-chat-translate').count(), 0, `${name}: the box and its rows have these`);
  await t.press(page.locator('#h5-more-chat-docs'));
  await page.locator('#h5-design-sheet').waitFor(WAIT);
  await page.keyboard.press('Escape');
  await page.locator('#h5-design-sheet').waitFor({ state: 'hidden', ...WAIT });
  // Typing "/" offers the commands above the row.
  await input.fill('');
  await input.click();
  await input.pressSequentially('/te');
  const offered = page.locator('#h5-chat-slash-suggest');
  await offered.waitFor(WAIT);
  await settled(page);
  const list = await offered.boundingBox();
  assert.ok(list.y + list.height <= (await rect(page, '#h5-bottom .h5-composer')).top + 1, `${name}: the list is above the box`);
  await shot(page, `${name}-slash`);
  await input.fill('');

  // Sending: the text is translated, the pictures go with it.
  await input.fill('look again');
  await page.locator('#h5-translate-send[data-shown]').waitFor(WAIT);
  await shot(page, `${name}-typed`);
  engine.state.translations.length = 0;
  if (touch) {
    // The arrow held makes a new line and sends nothing; a text with Chinese has its own "Translate and send" button.
    await page.locator('#h5-translate-send').click({ delay: 650 });
    await until(async () => (await input.inputValue()) === 'look again\n', `${name}: the held arrow made a new line`);
    assert.equal(calls(engine, '/messages').length, 0, `${name}: and sent nothing`);
    await input.fill('look again');
    assert.equal(await page.locator('#h5-line-translate').count(), 0, `${name}: no Translate button for English`);
    await input.fill('\u518d\u770b');
    await page.locator('#h5-line-translate').tap();
  } else await input.press('Alt+Enter');
  await until(() => calls(engine, '/messages').length === 1, `${name}: sent`);
  assert.deepEqual([calls(engine, '/messages')[0].body.text, calls(engine, '/messages')[0].body.images.length, engine.state.translations], ['Translated text', 2, [touch ? '\u518d\u770b' : 'look again']], name);
  await until(async () => (await input.inputValue()) === '' && !(await page.locator('#h5-chat-images .h5-chat-image').count()), 'an empty row');
  if (!touch) {
    // The chat's own keys: Shift+Enter is a new line, Enter sends as typed; a message of a running turn waits.
    await input.click();
    await page.keyboard.type('one');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('two');
    assert.equal(await input.inputValue(), 'one\ntwo');
    await page.keyboard.press('Enter');
    await until(() => calls(engine, '/messages').length === 2, 'as typed');
    assert.equal(calls(engine, '/messages')[1].body.text, 'one\ntwo');
    engine.chat.setState('running');
    await page.locator('#h5-chat-stop').waitFor(WAIT);
    await page.keyboard.type('later');
    await page.locator('#h5-translate-send[data-shown]').waitFor(WAIT);
    assert.equal(await page.locator('#h5-chat-stop').isVisible(), true, 'Send beside Stop');
    await page.keyboard.press('Enter');
    await page.locator('.h5-chat-queued', { hasText: 'later' }).waitFor(WAIT);
    await shot(page, `${name}-queued`);
  }
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

// One line at both sides of a phone, 12px from the edge (the owner's request, 2026-12-28, prototype pr-dme1lm7ua2): the conversation, the box's border, the rows,
// what stands on the box and the Recent row's first tile; 8px free under the lowest row, none while a keyboard is up.
const edgesOf = page => page.evaluate(() => {
  const box = node => { if (!node) return null; const b = node.getBoundingClientRect(); return b.width ? { left: b.left, right: b.right, top: b.top, bottom: b.bottom } : null; };
  const one = selector => box(document.querySelector(selector));
  const all = selector => [...document.querySelectorAll(selector)];
  return {
    answer: box(all('.h5-chat-md').at(-1)), message: box(all('.h5-chat-bubble').at(-1)), composer: one('#h5-bottom .h5-composer'), model: one('.h5-chat-model-name'),
    context: box(all('.h5-chat-footer-info > [data-part]').at(-1)), mode: one('.h5-chat-mode-words'), footer: one('#h5-chat-footer'), note: one('#h5-draft-note'), upload: one('#h5-upload-row'), card: one('.h5-chat-request'), strip: one('.h5-chat-strip > div:last-child'),
    queued: one('.h5-chat-queued'), recent: one('#h5-recent-row'), tiles: one('.h5-recent-strip'), circle: one('.h5-recent-circle'), height: innerHeight, width: innerWidth,
    second: one('.h5-chat-footer-mode'), words: document.querySelector('.h5-chat-context')?.textContent,
  };
});
async function edges(browser, base, engine, { width, height }) {
  const name = `edges-${width}`;
  engine.reset();
  const t = await openPage(browser, base, { width, height, touch: true });
  const { page } = t;
  await rowOn(page);
  await said(page);
  const at = (actual, expected, what) => near(actual, expected, 1, `${name}: ${what}`);
  const line = (g, parts) => {
    for (const part of parts) { assert.ok(g[part], `${name}: ${part} is shown`); at(g[part].left, 12, `${part}, left`); at(g[part].right, width - 12, `${part}, right`); }
  };
  // Without a Recent row the lowest row of the page keeps the room itself.
  assert.equal(await page.locator('#h5-recent-row').count(), 0, `${name}: one recent session, no row`);
  let g = await edgesOf(page);
  at(g.second.bottom, height - 8, '8px under the last status row');
  await page.goto(`${base}/h5?openTerminal=local:1:t2`);
  await page.waitForFunction(() => window.H5UI?.get().shownTarget?.terminalId === 't2', null, WAIT);
  await page.goto(`${base}/h5?openTerminal=local:1:t1`);
  await rowOn(page);
  await said(page);
  await page.locator('#h5-recent-row .h5-recent-circle').nth(1).waitFor(WAIT);
  setTasks(engine, threeTasks());
  await page.locator('#h5-chat-tasks[data-count="3"]').waitFor(WAIT);
  await settled(page);
  g = await edgesOf(page);
  line(g, ['composer']);
  at(g.answer.left, 12, 'the conversation'); at(g.message.right, width - 12, 'the message');
  at(g.model.left, 12, 'the first row'); at(g.context.right, width - 12, 'the context');
  at(g.mode.left, 12, 'the second row');
  assert.match(g.words, /38%/, `${name}: the context is said`);
  at(g.circle.left, 12, 'the first tile'); at(g.tiles.left, 0, 'the strip scrolls from the edge'); at(g.tiles.right, width, 'the strip scrolls to the edge');
  at(g.recent.bottom, height, 'the row ends the page'); at(g.tiles.bottom, height - 8, '8px under the Recent row');
  await shot(page, `${name}-rows`);
  // What stands on the box or belongs to it.
  await page.evaluate(() => window.H5UI.set({ draftNote: { kind: 'text', text: 'Draft from your computer' }, upload: { name: 'a.txt', loaded: 1, size: 2, progress: 50, waiting: 0 } }));
  await page.locator('#h5-upload-row').waitFor(WAIT);
  await settled(page);
  g = await edgesOf(page);
  line(g, ['upload']);
  at(g.note.left, 12, 'the draft note');
  await page.evaluate(() => window.H5UI.set({ draftNote: null, upload: null }));
  engine.chat.setState('waiting');
  engine.chat.ask(fx.PERMISSION);
  await page.locator('.h5-chat-request').waitFor(WAIT);
  engine.chat.setDecisions([{ id: 'd_000000000001', tool_use_id: 'toolu_d1', question: 'Keep the task rows while typing?', options: [{ label: 'Keep', consequence: 'Always seen' }, { label: 'Hide', consequence: 'More room' }], recommended: 0, going_with: null, reason: null, state: 'open', created_at: new Date().toISOString() }]);
  await page.locator('.h5-chat-strip').waitFor(WAIT);
  await settled(page);
  g = await edgesOf(page);
  line(g, ['card', 'strip', 'composer']);
  await shot(page, `${name}-request`);
  // While a keyboard is up nothing is added under the row.
  await page.locator('#h5-translate-input').focus();
  await page.setViewportSize({ width, height: height - 300 });
  await until(() => page.evaluate(() => window.H5UI.get().softKeyboard), `${name}: the keyboard is up`);
  await settled(page);
  g = await edgesOf(page);
  at(g.tiles.bottom, height - 300, 'no room under the row over a keyboard');
  await shot(page, `${name}-keyboard`);
  engine.chat.decisions = null;
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

// The box's parts, measured.
const boxOf = page => page.evaluate(() => {
  const r = selector => { const node = document.querySelector(selector); if (!node || getComputedStyle(node).visibility === 'hidden') return null; const b = node.getBoundingClientRect(); return b.width ? { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height } : null; };
  const last = [...document.querySelectorAll('.h5-chat-scroll [data-rows] > *')].at(-1);
  const composer = document.querySelector('#h5-bottom .h5-composer');
  return {
    two: composer.hasAttribute('data-two'), box: r('#h5-bottom .h5-composer'), field: r('#h5-translate .h5-translate-input'), plus: r('#h5-line-tools'), mic: r('#h5-line-mic'),
    send: r('#h5-translate-send'), stop: r('#h5-chat-stop'), translate: r('#h5-line-translate'),
    sendOff: document.querySelector('#h5-translate-send').getAttribute('aria-disabled'),
    icon: r('#h5-line-tools svg'), text: document.querySelector('#h5-translate-input').getBoundingClientRect().left,
    // How far the conversation's last line is above the box.
    above: composer.getBoundingClientRect().top - last.getBoundingClientRect().bottom,
  };
});
const rowsAre = (page, two) => until(async () => (await boxOf(page)).two === two, two ? 'two rows' : 'one row');

// One row at rest, two with the focus: the draft over "+", the microphone and send.
async function twoRows(browser, base, engine, view) {
  const { touch, reduced } = view;
  const name = `two-rows-${touch ? 'phone' : 'computer'}${reduced ? '-reduced' : ''}`;
  engine.reset();
  const t = await openPage(browser, base, view);
  const { page } = t;
  if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' });
  await rowOn(page);
  await said(page);
  const input = page.locator('#h5-translate-input');
  const blur = () => page.evaluate(() => document.activeElement.blur());
  // A conversation longer than the view, so it is at its end.
  engine.chat.push({ type: 'user', id: 'long', text: Array.from({ length: 80 }, (_, i) => `line ${i + 1}`).join('\n'), images: 0, source: 'page' });
  await page.waitForFunction(() => { const list = document.querySelector('.h5-chat-scroll'); return list.scrollHeight > list.clientHeight + 100; }, null, WAIT);
  await page.mouse.move(2, 200);
  await blur();
  await rowsAre(page, false);
  await settled(page);
  const rest = await boxOf(page);
  near(rest.box.height, touch ? 38 : 44, 1, `${name}: one row at rest`);
  assert.equal(rest.send, null, `${name}: no send mark at rest`);
  assert.ok(rest.plus.left > view.width / 2 && Math.abs(rest.plus.bottom - rest.mic.bottom) < 1, `${name}: the controls at the right ${JSON.stringify(rest)}`);

  // The motion of the opening: transform and opacity only, ending where the layout is.
  await page.evaluate(() => {
    window.moves = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) { if (this.closest('.h5-composer')) window.moves.push(...[].concat(frames).flatMap(frame => Object.keys(frame))); return animate.call(this, frames, options); };
  });
  await input.focus();
  await rowsAre(page, true);
  await settled(page);
  const open = await boxOf(page);
  const what = `${name}: ${JSON.stringify(open)}`;
  near(open.box.height, touch ? 78 : 74, 1, `two rows, ${what}`);
  near(open.box.bottom, rest.box.bottom, 1, `it grows upward, ${what}`);
  near(open.field.width, open.box.width - 2 - (open.field.left - open.box.left - 1) - (touch ? 2 : 9), 1.5, `the draft has the whole row, ${what}`);
  assert.ok(open.field.bottom <= open.plus.top + 0.5, `the controls are under it, ${what}`);
  near(open.icon.left, open.text, 1, `"+" at the left, on the draft's edge, ${what}`);
  assert.ok(open.plus.left < view.width / 2 && open.send.right > open.box.right - 14 && open.mic.right <= open.send.left + 0.5, `microphone and send at the right, ${what}`);
  for (const part of ['plus', 'mic', 'send']) assert.deepEqual([open[part].width, open[part].height].map(Math.round), touch ? [40, 36] : [28, 28], `${part}, ${what}`);
  near(open.mic.bottom, rest.mic.bottom, 1, `the microphone keeps its height on the page, ${what}`);
  assert.equal(open.sendOff, 'true', `send waits, dim, ${what}`);
  // The list goes to its end again before the next frame is painted.
  await until(async () => Math.abs((await boxOf(page)).above - rest.above) <= 1, `the conversation's last line stays over the box, ${what}`);
  const moved = await page.evaluate(() => window.moves);
  assert.ok(moved.every(key => key === 'transform' || key === 'opacity'), `${name}: ${moved}`);
  assert.equal(moved.includes('transform'), !reduced, `${name}: nothing moves with reduced motion ${moved}`);
  await shot(page, `${name}-open`);

  // The dim mark does nothing and keeps the focus.
  const ring = kit.centre(await rect(page, '#h5-translate-send')); // by its place: it says it is disabled
  if (touch) await page.touchscreen.tap(ring.x, ring.y); else await page.mouse.click(ring.x, ring.y);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'h5-translate-input', `${name}: the focus stays`);
  assert.equal(calls(engine, '/messages').length, 0);
  // Typing moves nothing sideways; "Translate and send" and Stop come left of the microphone.
  await input.pressSequentially('look');
  await until(async () => (await boxOf(page)).sendOff === null, 'send is ready');
  const typed = await boxOf(page);
  for (const part of ['plus', 'mic', 'send']) near(typed[part].left, open[part].left, 0.5, `${name}: ${part} keeps its place`);
  if (touch) {
    await input.fill('\u518d\u770b');
    await page.locator('#h5-line-translate').waitFor(WAIT);
    const chinese = await boxOf(page);
    for (const part of ['plus', 'mic', 'send']) near(chinese[part].left, open[part].left, 0.5, `${name}: ${part} with Translate`);
    assert.ok(chinese.translate.right <= chinese.mic.left + 0.5, `${name}: Translate left of the microphone`);
  }
  engine.chat.setState('running');
  await page.locator('#h5-chat-stop').waitFor(WAIT);
  await settled(page);
  const busy = await boxOf(page);
  for (const part of ['plus', 'mic', 'send']) near(busy[part].left, open[part].left, 0.5, `${name}: ${part} with Stop`);
  assert.ok(busy.stop.right <= busy.mic.left + 0.5 && Math.abs(busy.stop.top - busy.mic.top) < 1, `${name}: Stop left of the microphone`);
  await shot(page, `${name}-busy`);
  engine.chat.setState('idle');
  await page.locator('#h5-chat-stop').waitFor({ state: 'detached', ...WAIT });

  // A draft keeps the box open without the focus, all its lines shown.
  await input.fill('one\ntwo\nthree');
  await settled(page);
  const lines = await boxOf(page);
  near(lines.box.height, open.box.height + (touch ? 36 : 40), 1.5, `${name}: three lines`);
  await blur();
  await settled(page);
  const left = await boxOf(page);
  assert.equal(left.two, true, `${name}: a draft keeps two rows`);
  near(left.box.height, lines.box.height, 1, `${name}: and its lines`);
  await input.fill('');
  await blur();
  await rowsAre(page, false);
  await settled(page);
  near((await boxOf(page)).box.height, rest.box.height, 1, `${name}: one row again`);

  // A press on the box's own room opens it; a press outside closes it once the pointer is let go.
  const card = await rect(page, '#h5-bottom .h5-composer');
  if (touch) await page.touchscreen.tap(card.left + 4, (card.top + card.bottom) / 2); else await page.mouse.click(card.left + 4, (card.top + card.bottom) / 2);
  await rowsAre(page, true);
  const two = await boxOf(page);
  if (touch) {
    await page.touchscreen.tap(two.box.left + two.box.width / 2, two.plus.top + 4);
    await blur();
    await rowsAre(page, false);
    const chosen = page.waitForEvent('filechooser', WAIT);
    await page.locator('#h5-line-tools').tap();
    await chosen;
    assert.notEqual(await page.evaluate(() => document.activeElement.id), 'h5-translate-input', `${name}: a finger's "+" leaves the focus where it was`);
  } else {
    await page.mouse.click(two.box.left + two.box.width / 2, two.plus.top + 4);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'h5-translate-input', `${name}: the second row's room keeps the focus`);
    // A menu (a right click on the box) leaves the box as it is.
    await page.locator('#h5-translate-input').click({ button: 'right' });
    await page.locator('#h5-chat-add-docs').waitFor(WAIT);
    await settled(page);
    assert.equal((await boxOf(page)).two, true, `${name}: two rows under the menu`);
    await page.keyboard.press('Escape');
    await page.locator('#h5-chat-add-docs').waitFor({ state: 'hidden', ...WAIT });
    await blur();
    await rowsAre(page, false);
    // "+" of the resting box opens the file picker, and with a pointer the caret goes into the box.
    const chosen = page.waitForEvent('filechooser', WAIT);
    await page.locator('#h5-line-tools').click();
    await chosen;
    await rowsAre(page, true);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'h5-translate-input', `${name}: the caret is in the box`);
    await blur();
    await rowsAre(page, false);
    await input.focus();
    await rowsAre(page, true);
    await page.mouse.move(view.width / 2, 200);
    await page.mouse.down();
    await page.waitForTimeout(100);
    assert.equal((await boxOf(page)).two, true, `${name}: not under a pressed pointer`);
    await page.mouse.up();
    await rowsAre(page, false);
  }
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

// A finger on the row: a pull up (nothing), a tap, the arrow held, the microphone held.
async function fingers(browser, base, engine) {
  engine.reset();
  const t = await openPage(browser, base, { width: 390, height: 844, touch: true });
  const { page } = t;
  await rowOn(page);
  const cdp = await t.context.newCDPSession(page);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const drag = async (from, dx, dy) => {
    await touch('touchStart', from.x, from.y);
    for (let i = 1; i <= 12; i += 1) { await touch('touchMove', from.x + dx * i / 12, from.y + dy * i / 12); await page.waitForTimeout(16); }
    await page.waitForTimeout(120);
    await touch('touchEnd');
  };
  const middle = async selector => kit.centre(await rect(page, selector));
  const switcher = () => page.evaluate(() => Boolean(window.H5UI.get().switcher));
  // A pull up on the box or the rows under it opens nothing (the Recent row took its place, the owner's decision of 2026-12-28) and is no tap.
  for (const selector of ['#h5-translate-input', '.h5-chat-footer-mode', '#h5-chat-selector', '#h5-chat-folder']) {
    await drag(await middle(selector), 0, -420);
    await page.waitForTimeout(350);
    assert.equal(await switcher(), false, `a pull up on ${selector} opens no sheet`);
    assert.equal(await page.locator('#h5-chat-settings').count(), 0, `${selector}: no tap`);
  }
  const conversation = await middle('.h5-chat-scroll');
  await drag(conversation, 0, -300);
  await page.waitForTimeout(350);
  assert.equal(await switcher(), false, 'the conversation keeps its own scroll');
  await page.evaluate(() => document.activeElement.blur());
  await drag(await middle('#h5-translate-input'), 1, -4);
  await until(() => page.evaluate(() => document.activeElement.id === 'h5-translate-input'), 'a small move is a tap');
  // The arrow held for half a second: a new line, nothing sent; the field keeps the focus.
  await page.locator('#h5-translate-input').fill('git status');
  await page.locator('#h5-translate-send[data-shown]').waitFor(WAIT);
  const arrow = await middle('#h5-translate-send');
  await touch('touchStart', arrow.x, arrow.y);
  await until(async () => (await page.locator('#h5-translate-input').inputValue()) === 'git status\n', 'the arrow held makes a new line');
  await touch('touchEnd');
  await page.waitForTimeout(450);
  assert.equal(calls(engine, '/messages').length, 0, 'the release of a held arrow sends nothing');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'h5-translate-input', 'the field keeps the focus');
  await page.locator('#h5-translate-input').fill('git status');
  await page.locator('#h5-translate-send[data-shown]').tap();
  await until(() => calls(engine, '/messages').length === 1, 'a tap sends');
  engine.chat.setState('running');
  await page.locator('#h5-chat-stop').waitFor(WAIT);
  const interrupts = calls(engine, '/interrupt').length;
  await page.locator('#h5-chat-stop').tap();
  await until(() => calls(engine, '/interrupt').length === interrupts + 1, 'a tap on Stop');
  engine.chat.setState('idle');
  await page.locator('#h5-chat-stop').waitFor({ state: 'detached', ...WAIT });
  assert.deepEqual([calls(engine, '/messages').map(call => call.body.text), engine.state.translations.filter(text => text === 'git status')], [['git status'], []], 'sent as typed, once');
  // The microphone: it keeps the finger; released far from it nothing is sent; released in place the words are sent as spoken.
  const mic = await middle('#h5-line-mic');
  const listening = () => page.waitForFunction(() => document.getElementById('h5-voice').voiceInput.state === 'listening', null, { timeout: 8000 });
  const quiet = () => page.waitForFunction(() => document.getElementById('h5-voice').voiceInput.state === 'idle', null, { timeout: 8000 });
  await page.evaluate(() => { window.lastWords = 'run the tests'; });
  engine.state.translations.length = 0;
  await touch('touchStart', mic.x, mic.y);
  await listening();
  await page.waitForTimeout(400);
  await shot(page, 'phone-voice');
  await touch('touchEnd');
  await until(() => calls(engine, '/messages').length === 2, 'the words are sent');
  assert.deepEqual([calls(engine, '/messages')[1].body.text, engine.state.translations], ['run the tests', []]);
  await quiet();
  await touch('touchStart', mic.x, mic.y);
  await listening();
  for (let i = 1; i <= 10; i += 1) await touch('touchMove', mic.x - 18 * i, mic.y - 45 * i);
  assert.equal(await switcher(), false, 'the microphone keeps the finger');
  await touch('touchEnd');
  await quiet();
  assert.equal(calls(engine, '/messages').length, 2);
  // With the keyboard's room taken the rows stay on the page, above it.
  await page.locator('#h5-translate-input').fill('');
  await page.setViewportSize({ width: 390, height: 480 });
  await until(async () => (await rect(page, '#h5-bottom')).bottom <= 480.5, 'over the keyboard');
  await shot(page, 'phone-keyboard');
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

// An empty chat; the switch off and on, with the draft kept.
async function others(browser, base, engine, view) {
  const name = view.touch ? 'phone' : 'computer';
  engine.reset({ history: [] });
  const empty = await openPage(browser, base, view);
  await rowOn(empty.page);
  await empty.page.locator('.h5-chat-hello').waitFor(WAIT);
  await shot(empty.page, `${name}-empty`);
  const hello = await rect(empty.page, '.h5-chat-hello');
  assert.ok(hello.bottom <= (await rect(empty.page, '#h5-bottom')).top + 1, 'the greeting is above the row');
  assert.deepEqual(empty.errors, []);
  await empty.context.close();

  engine.reset();
  const t = await openPage(browser, base, view);
  const { page } = t;
  await rowOn(page);
  const input = page.locator('#h5-translate-input');
  await input.fill('a draft of the first');
  // The switch in the session's menu, there and back.
  const flip = async () => {
    await t.press(page.locator('#h5-header-more'));
    await page.locator('#h5-input-block').waitFor(WAIT);
    await t.press(page.locator('#h5-input-block'));
    await page.keyboard.press('Escape');
    await page.locator('#h5-input-block').waitFor({ state: 'detached', ...WAIT });
  };
  await flip();
  await page.locator('.h5-chat-statusrow').waitFor(WAIT);
  await page.locator('#h5-chat-plus').waitFor(WAIT);
  await settled(page);
  assert.deepEqual(await page.evaluate(() => [document.getElementById('h5-bottom').hasAttribute('data-block'), document.querySelectorAll('#h5-row-prompt, #h5-chat-footer .h5-chat-footer, #h5-line-mic').length, Math.round(document.querySelector('.h5-composer').getBoundingClientRect().height)]), [false, 0, 44], 'the classic composer');
  assert.equal(await input.inputValue(), 'a draft of the first', 'the draft stays');
  await shot(page, `${name}-classic`);
  await flip();
  await rowOn(page);
  assert.equal(await input.inputValue(), 'a draft of the first', 'and with the row again');
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

// One percentage in the model's line, the context's; the plan's usage is drawn there only near its limit. The folder says its own name, the title its path.
async function percents(browser, base, engine, view, used) {
  const near = used >= 80;
  const name = `${view.touch ? `phone-${view.width}` : 'computer'}-${near ? 'near-limit' : 'far-from-limit'}`;
  const cwd = '/Users/someone/data/SELF-CHAT';
  engine.reset();
  engine.chat.info.cwd = cwd;
  const t = await openPage(browser, base, { ...view, usage: used });
  const { page } = t;
  await rowOn(page);
  await said(page);
  await until(async () => (await page.locator('#h5-chat-selector').getAttribute('title')).includes(`${used}%`), `${name}: the usage in the selector's title`);
  if (near) await page.locator('.h5-chat-footer-info .h5-chat-limit', { hasText: `Limit ${used}%` }).waitFor(WAIT);
  await settled(page);
  const row = await page.locator('.h5-chat-footer-info').innerText();
  // At 320 wide near the limit the context is given up, as the narrow row's order has it (`fitFooter`): the limit is the one percentage then.
  const given = (await page.locator('.h5-chat-footer-info').getAttribute('data-drop')).includes('context');
  assert.ok(!given || (near && view.width < 360), `${name}: the context stays`);
  assert.equal((row.match(/%/g) || []).length, near && !given ? 2 : 1, `${name}: ${row}`);
  assert.equal(await page.locator('.h5-chat-limit').count(), near ? 1 : 0, `${name}: the limit`);
  assert.equal(row.includes('\u2022'), near, `${name}: the bullet goes with the limit`);
  assert.equal(await page.locator('.h5-chat-context').textContent(), 'Context 38%', name);
  const folder = page.locator('#h5-chat-folder');
  assert.equal(await folder.textContent(), 'SELF-CHAT', `${name}: the folder's own name`);
  assert.equal((await folder.getAttribute('title')).replace(/\u2063/g, ''), '~/data/SELF-CHAT', `${name}: the whole path in the title`);
  assert.ok(await page.locator('.h5-chat-footer-info').evaluate(node => node.scrollWidth <= node.clientWidth + 1), `${name}: it fits`);
  await shot(page, name);
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

// The tasks of the rows' checks, of the shape of the server's records.
const background = (id, extra = {}) => ({ id, tool_use_id: `toolu_${id}`, type: 'local_bash', description: id, status: 'running', background: true, summary: null, output_file: null, ended_at: null, started_at: Date.now() - 60000, ...extra });
const threeTasks = () => [
  background('m1', { description: 'CI run of main', monitor: true, started_at: Date.now() - 370000, last_event_at: Date.now() - 40000 }),
  background('a1', { type: 'local_agent', agent_type: 'general-purpose', description: 'Reading test helpers', tokens: 315200, started_at: Date.now() - 135000 }),
  background('s1', { description: 'npm run test:quick -- test/chat.test.js', started_at: Date.now() - 74000 }),
];
const shellTasks = () => [
  ...threeTasks().filter(task => task.id !== 'a1'),
  background('s2', { description: 'Build the Android app', started_at: Date.now() - 20000 }),
];
// Two sub-agents, three shells and a monitor.
const mixedTasks = () => [...threeTasks(),
  background('a2', { type: 'local_agent', agent_type: 'Explore', description: 'Searching for taskList callers', tokens: 800, started_at: Date.now() - 30000 }),
  background('s2', { description: 'Build the Android app', started_at: Date.now() - 20000 }),
  background('s3', { description: 'tail -f server.log', started_at: Date.now() - 10000 }),
];
// Seven sub-agents and three shells.
const manyTasks = () => [
  ...['s1', 's2', 's3'].map(id => background(id, { description: `npm run ${id}`, started_at: Date.now() - 200000 })),
  ...[1, 2, 3, 4, 5, 6, 7].map(n => background(`a${n}`, { type: 'local_agent', agent_type: n === 1 ? 'general-purpose' : 'Explore', description: `Agent work ${n}`, tokens: 1000 * n, started_at: Date.now() - 100000 + n * 1000 })),
];
const setTasks = (engine, tasks) => { engine.chat.tasks = tasks; engine.chat.push({ type: 'tasks', tasks }); };
const listAt = page => page.evaluate(() => { const node = document.querySelector('.h5-chat-scroll'); return { top: node.scrollTop, left: node.scrollHeight - node.scrollTop - node.clientHeight }; });

// The background tasks: never a row of their own under the box (the two rows keep their height), and listed in the side panel.
async function taskPanel(browser, base, engine, view) {
  const { width, height, touch, zh } = view;
  const name = `tasks-${touch ? 'phone' : 'computer'}-${width}${zh ? '-zh' : ''}`;
  engine.reset({ history: [...fx.historyMessages(CWD), ...Array.from({ length: 30 }, (_, i) => fx.assistant(`long${i}`, [fx.text(`Line ${i}.`)]))] });
  const t = await openPage(browser, base, view);
  const { page } = t;
  await rowOn(page);
  await said(page);
  const panel = page.locator('#h5-chat-panel');
  const footerHeight = () => page.locator('#h5-chat-footer').evaluate(node => node.getBoundingClientRect().height);
  const boxBottom = () => page.locator('#h5-bottom .h5-composer').evaluate(node => node.getBoundingClientRect().bottom);
  const close = async () => {
    if (touch) await page.keyboard.press('Escape'); else await page.locator('#h5-chat-panel-close').click();
    await panel.waitFor({ state: 'detached', ...WAIT });
    await settled(page);
  };
  await settled(page);
  const empty = await footerHeight();
  const bottom = await boxBottom();
  const still = async what => {
    await settled(page);
    near(await footerHeight(), empty, 0.5, `${name}: ${what}, two rows of one height`);
    near(await boxBottom(), bottom, 0.5, `${name}: ${what}, the box does not move`);
  };
  for (const [tasks, count, what] of [[shellTasks(), 3, 'shells'], [mixedTasks(), 6, 'sub-agents'], [manyTasks(), 10, 'many']]) {
    setTasks(engine, tasks);
    await page.locator(`#h5-chat-tasks[data-count="${count}"]`).waitFor(WAIT);
    await still(what);
  }
  // A long error is cut to the one line; the title has all of it.
  const long = `The request failed: ${'the service did not answer in time '.repeat(6)}`;
  engine.chat.push({ type: 'state', state: 'error', error: { code: 'CHAT_FAILED', message: long } });
  await page.locator('.h5-chat-status[data-state="error"]').waitFor(WAIT);
  await still('a long error');
  assert.ok((await page.locator('.h5-chat-status').getAttribute('title')).includes('did not answer'), name);
  await shot(page, `${name}-error`);
  await t.press(page.locator('.h5-chat-status'));
  await page.locator('.h5-notices', { hasText: 'did not answer in time' }).waitFor(WAIT);
  await still('the error said in a notice');
  engine.chat.setState('idle');

  // The panel: two lines for a running task, shells and monitors without tokens.
  setTasks(engine, mixedTasks());
  await page.locator('#h5-chat-tasks[data-count="6"]').waitFor(WAIT);
  await shot(page, `${name}-closed`);
  await t.press(page.locator('#h5-chat-tasks'));
  await panel.locator('.h5-chat-panel-card').nth(5).waitFor(WAIT);
  await settled(page);
  assert.equal(await panel.locator('.h5-chat-task-stop').count(), 6, `${name}: each can be stopped`);
  const cards = await panel.locator('.h5-chat-panel-card').evaluateAll(nodes => nodes.map(node => {
    const part = selector => node.querySelector(selector);
    const rect = selector => part(selector).getBoundingClientRect();
    return { kind: part('.h5-chat-panel-kind').textContent, tokens: part('.h5-chat-panel-tokens').textContent, height: node.getBoundingClientRect().height, lines: rect('.h5-chat-panel-words').top - rect('.h5-chat-panel-kind').top, under: rect('.h5-chat-panel-words').left - rect('.h5-chat-panel-kind').left };
  }));
  const what = `${name}: ${JSON.stringify(cards)}`;
  assert.ok(cards.every(card => card.lines > 10 && Math.abs(card.under) < 1 && card.height < 66), `two lines, the words under the type, ${what}`);
  assert.ok(cards.filter(card => ['shell', 'monitor'].includes(card.kind)).every(card => !card.tokens), what);
  assert.ok(cards.some(card => card.kind === 'general-purpose' && card.tokens === '\u2193 315.2k'), what);
  await t.press(page.locator('#h5-chat-panel .h5-chat-panel-name', { hasText: 'npm run test:quick' }));
  await page.locator('#h5-chat-panel .h5-chat-panel-done', { hasText: 'line two' }).waitFor(WAIT);
  await shot(page, `${name}-panel`);
  if (touch) {
    const box = await panel.boundingBox();
    near(box.width, Math.min(320, width - 56), 0.5, `${name}: the panel's width`);
    near(box.x + box.width, width, 0.5, `${name}: at the right edge`);
  } else {
    near((await panel.boundingBox()).width, 320, 0.5, name);
    near(await footerHeight(), empty, 0.5, `${name}: the rows keep their height beside the panel`);
    near(await boxBottom(), bottom, 0.5, `${name}: the box does not move up or down`);
  }
  await close();

  // One count everywhere: the footer, the panel's tab and its heading count the background tasks; what the turn waits for is listed below, uncounted.
  const foreground = [
    background('f1', { description: 'Check the types', background: false, started_at: Date.now() - 9000 }),
    background('f2', { type: 'local_agent', agent_type: 'Explore', description: 'Reading the footer', background: false, started_at: Date.now() - 5000 }),
  ];
  const panelList = () => panel.locator('.h5-chat-panel-head, .h5-chat-panel-card[data-state="running"]').evaluateAll(nodes => nodes.map(node => node.dataset.group || node.querySelector('.h5-chat-panel-name').textContent));
  const tab = () => panel.getByRole('tab').nth(1).textContent();
  setTasks(engine, [...threeTasks(), ...foreground]);
  await page.locator('#h5-chat-tasks[data-count="3"]').waitFor(WAIT);
  await t.press(page.locator('#h5-chat-tasks'));
  await panel.locator('.h5-chat-panel-head[data-group="turn"]').waitFor(WAIT);
  await settled(page);
  assert.equal(await tab(), zh ? '\u540e\u53f0\u4efb\u52a1 3' : 'Background tasks 3', name);
  assert.equal(await panel.locator('[data-group="beside"] span').first().textContent(), zh ? '\u6b63\u5728\u8fd0\u884c 3' : 'Running 3', name);
  assert.equal(await panel.locator('[data-group="turn"]').textContent(), zh ? '\u672c\u8f6e\u6b63\u5728\u6267\u884c' : 'In this turn', name);
  const listed = await panelList();
  assert.deepEqual([listed.indexOf('beside'), listed.indexOf('turn'), listed.length], [0, 4, 7], `${name}: ${listed}`);
  assert.ok(listed[5].includes('Check the types') && listed[6].includes('Reading the footer'), `${name}: ${listed}`);
  assert.equal(await panel.locator('.h5-chat-task-stop').count(), 5, `${name}: each can be stopped`);
  assert.equal(await panel.locator('.h5-chat-stop-all').count(), 1, name);
  await shot(page, `${name}-panel-turn`);
  // Only what the turn waits for: no "Running 0", no number on the tab, and "Stop all tasks" is still there.
  setTasks(engine, foreground);
  await panel.locator('.h5-chat-panel-head[data-group="beside"]').waitFor({ state: 'detached', ...WAIT });
  assert.equal(await tab(), zh ? '\u540e\u53f0\u4efb\u52a1' : 'Background tasks', name);
  assert.equal(await panel.locator('[data-group="turn"] .h5-chat-stop-all').count(), 1, name);
  await close();

  setTasks(engine, mixedTasks());
  await page.locator('#h5-chat-tasks[data-count="6"]').waitFor(WAIT);
  if (touch) await swipes(t, { name, width, height });
  else if (width === 1440) await kept(t, { name, width });
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

// A phone's swipes, with real touch events: from just inside the right edge it pulls the panel out, a swipe back closes it; the Recent row and
// a start at the very edge or further in do not.
async function swipes({ page, context }, { name, width }) {
  const cdp = await context.newCDPSession(page);
  const swipe = async (x, y, dx) => {
    const touch = (type, at) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: at, y }] });
    await touch('touchStart', x);
    for (let i = 1; i <= 8; i += 1) { await touch('touchMove', x + (dx * i) / 8); await page.waitForTimeout(30); }
    await touch('touchEnd');
  };
  const panel = page.locator('#h5-chat-panel');
  await swipe(width - 5, 300, -200);
  await swipe(width - 100, 300, -200);
  await page.waitForTimeout(400);
  assert.equal(await panel.count(), 0, `${name}: only from the strip`);
  // Over something that scrolls sideways (a code block) the swipe is the block's.
  await page.evaluate(() => {
    const block = document.createElement('div');
    block.id = 'wide-block';
    block.style.cssText = 'position:fixed;left:0;right:0;top:270px;height:60px;overflow-x:auto;z-index:5';
    block.innerHTML = '<div style="width:2000px;height:40px"></div>';
    document.getElementById('h5-app').appendChild(block);
  });
  await swipe(width - 40, 300, -200);
  await page.waitForTimeout(400);
  assert.equal(await panel.count(), 0, `${name}: not over a block that scrolls sideways`);
  await page.evaluate(() => document.getElementById('wide-block').remove());
  await swipe(width - 40, 300, -200);
  await panel.waitFor(WAIT);
  await settled(page);
  await swipe(width - 200, 400, 200);
  await panel.waitFor({ state: 'detached', ...WAIT });
  await settled(page);
  // The system's Back closes it too.
  await page.locator('#h5-chat-tasks').tap();
  await panel.waitFor(WAIT);
  await settled(page);
  await page.goBack();
  await panel.waitFor({ state: 'detached', ...WAIT });
}

// A computer: the panel stays as the person left it, on this device, and lies over a conversation that would get under 640px.
async function kept({ page }, { name, width }) {
  const panel = page.locator('#h5-chat-panel');
  const area = () => page.locator('.h5-app').evaluate(node => node.getBoundingClientRect().width);
  const whole = await area();
  await page.locator('#h5-chat-panel-button').click();
  await panel.waitFor(WAIT);
  await settled(page);
  await page.reload();
  await panel.waitFor(WAIT);
  await rowOn(page);
  await settled(page);
  near(await area(), whole - 320, 1, `${name}: beside the panel after a reload`);
  await page.setViewportSize({ width: 960, height: 720 });
  await page.locator('#h5-chat-panel[data-over]').waitFor(WAIT);
  await settled(page);
  const narrow = await area();
  assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-chat-panel')), false, `${name}: over, not squeezing`);
  const [box, header] = [await panel.boundingBox(), await page.locator('#h5-app .h5-header').boundingBox()];
  near(box.y, header.y + header.height, 1, `${name}: under the header`);
  await shot(page, `${name}-narrow`);
  await page.locator('#h5-chat-panel-close').click();
  await panel.waitFor({ state: 'detached', ...WAIT });
  near(await area(), narrow, 0.5, `${name}: the conversation did not move`);
  await page.setViewportSize({ width, height: 900 });
  await page.reload();
  await rowOn(page);
  await said(page);
  await page.waitForTimeout(300);
  assert.equal(await panel.count(), 0, `${name}: closed stays closed`);
}

// A command that says its progress (`tcli progress`): the percentage after the counts under the box, the bar and its line in the panel, the failed
// files, "no update" after some minutes, and the result on its finished line.
async function progress(browser, base, engine, view) {
  const { width, touch, zh } = view;
  const name = `progress-${touch ? 'phone' : 'computer'}-${width}${zh ? '-zh' : ''}`;
  engine.reset();
  const t = await openPage(browser, base, view);
  const { page } = t;
  await rowOn(page);
  await said(page);
  const said41 = { done: 363, total: 875, failed: 1, eta_seconds: 360, label: 'Tests', fails: ['test/chat-task-rows.test.js'], running: ['test/installer.test.js (112 s)'], at: Date.now() };
  const run = extra => background('r1', { description: 'Run the affected tests', started_at: Date.now() - 492000, progress: said41, ...extra });
  setTasks(engine, [run(), background('m1', { description: 'CI run of main', monitor: true })]);
  const tasks = page.locator('#h5-chat-tasks[data-count="2"]');
  await tasks.waitFor(WAIT);
  const percent = zh ? '\u6d4b\u8bd5 41%' : 'Tests 41%';
  assert.equal(await tasks.textContent(), `1 shell \u00b7 1 monitor \u00b7 ${percent}`, name);
  assert.ok((await tasks.getAttribute('aria-label')).endsWith(percent), name);
  await settled(page);
  assert.ok((await geometryOf(page)).rows.every(row => row.over <= 1 && row.right <= width + 0.5), `${name}: the rows fit`);
  await shot(page, `${name}-closed`);
  await t.press(tasks);
  const panel = page.locator('#h5-chat-panel');
  const card = panel.locator('.h5-chat-panel-card[data-state="running"]').first();
  await card.locator('.h5-chat-progress-line').waitFor(WAIT);
  assert.equal(await card.locator('.MuiLinearProgress-root').getAttribute('aria-valuenow'), '41', name);
  assert.equal(await card.locator('.h5-chat-progress-line').textContent(), zh ? '363 / 875 \u00b7 \u5931\u8d25 1 \u00b7 \u7ea6\u5269 6 \u5206\u949f' : '363 / 875 \u00b7 1 of them failed \u00b7 About 6 min left', name);
  await t.press(card.locator('.h5-chat-panel-name'));
  await card.locator('.h5-chat-panel-fails', { hasText: 'chat-task-rows' }).waitFor(WAIT);
  await card.locator('.h5-chat-panel-long', { hasText: 'installer' }).waitFor(WAIT);
  await settled(page);
  await shot(page, `${name}-running`);
  // Nothing said for five minutes: the bar stays, and the line says so.
  setTasks(engine, [run({ progress: { ...said41, at: Date.now() - 5 * 60_000 - 2000 } })]);
  await card.locator('[data-part="stale"]').waitFor(WAIT);
  assert.match(await card.locator('[data-part="stale"]').textContent(), zh ? /5 \u5206\u949f\u6ca1\u66f4\u65b0/ : /No update for 5 min/, name);
  assert.equal(await card.locator('.MuiLinearProgress-root').count(), 1, name);
  assert.ok(await card.locator('.h5-chat-progress-line [data-part]').evaluateAll(nodes => nodes.every(node => node.getBoundingClientRect().right <= node.closest('.h5-chat-panel-card').getBoundingClientRect().right + 0.5)), `${name}: no part of the line is cut`);
  await shot(page, `${name}-stale`);
  const ended = (status, failed, fails) => run({ status, ended_at: Date.now(), progress: { done: 875, total: 875, failed, ...(fails ? { fails } : {}), at: Date.now() } });
  setTasks(engine, [ended('failed', 2, ['test/a.test.js', 'scripts/test-b-browser.cjs'])]);
  const done = panel.locator('.h5-chat-panel-finished .h5-chat-panel-card');
  await done.locator('.h5-chat-progress-line', { hasText: '875 / 875' }).waitFor(WAIT);
  await done.locator('.h5-chat-panel-fails', { hasText: 'test/a.test.js' }).waitFor(WAIT);
  await page.locator('#h5-chat-tasks').waitFor({ state: 'detached', ...WAIT });
  await settled(page);
  await shot(page, `${name}-failed`);
  setTasks(engine, [ended('completed', 0)]);
  await done.locator('[data-part="passed"]').waitFor(WAIT);
  await settled(page);
  await shot(page, `${name}-passed`);
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

(async () => {
  const engine = createEngine();
  const server = await new Promise(resolve => { const s = engine.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await kit.launch();
  try {
    await look(browser, base, engine, { width: 390, height: 844, touch: true, report: true });
    await look(browser, base, engine, { width: 1440, height: 900 });
    await look(browser, base, engine, { width: 960, height: 720 }); // a session area narrower than the reading column
    await look(browser, base, engine, { width: 320, height: 640, touch: true });
    await look(browser, base, engine, { width: 390, height: 844, touch: true, zh: true });
    await look(browser, base, engine, { width: 320, height: 640, touch: true, zh: true });
    await look(browser, base, engine, { width: 1440, height: 900, zh: true });
    for (const view of [{ width: 390, height: 844, touch: true }, { width: 1440, height: 900 }, { width: 320, height: 640, touch: true }]) {
      await percents(browser, base, engine, view, 29);
      await percents(browser, base, engine, view, 83);
    }
    for (const view of [{ width: 390, height: 844, touch: true }, { width: 1440, height: 900 }, { width: 390, height: 844, touch: true, reduced: true }]) {
      await twoRows(browser, base, engine, view);
    }
    for (const view of [{ width: 390, height: 844, touch: true }, { width: 1440, height: 900 }, { width: 1280, height: 800 }, { width: 320, height: 640, touch: true }, { width: 360, height: 800, touch: true }, { width: 390, height: 844, touch: true, zh: true }]) await taskPanel(browser, base, engine, view);
    for (const view of [{ width: 390, height: 844, touch: true }, { width: 1440, height: 900 }, { width: 320, height: 640, touch: true }, { width: 390, height: 844, touch: true, zh: true }, { width: 1440, height: 900, zh: true }]) await progress(browser, base, engine, view);
    for (const view of [{ width: 360, height: 800 }, { width: 390, height: 844 }, { width: 412, height: 915 }]) await edges(browser, base, engine, view);
    await fingers(browser, base, engine);
    await others(browser, base, engine, { width: 390, height: 844, touch: true });
    await others(browser, base, engine, { width: 1440, height: 900 });
    assert.deepEqual(kit.pageErrors, []);
    console.log('chat row browser checks passed');
  } catch (error) {
    const last = pages[pages.length - 1];
    if (SHOTS && last) await last.screenshot({ path: path.join(SHOTS, 'failed.png') }).catch(() => {});
    throw error;
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
