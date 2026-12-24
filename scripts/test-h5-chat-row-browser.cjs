// The bottom of a Claude chat: the input row and the two footer rows that look and work like the bottom of a Claude session in a terminal ("The input row and
// the footer rows" in docs/design/claude-chat-page.md), in real headless Chromium. The chat runs against a stand-in engine with the `/chat` routes of
// test-support/claude-chat-fixtures.js; the terminal it is measured against is the row's own kit (scripts/h5-input-row-kit.cjs). Claude is never started.
// - the look at 390 and 320px and on a computer, in English and Chinese, beside the terminal's row in the same window: the font, the height of one terminal
//   row, the mark, its place, the background; no box, no radius; a rule above and below; the footer rows in the same font and height;
// - typing and sending (translated; the arrow held for half a second: translated), a long draft that grows upward, Stop while Claude works, a request card and
//   thumbnails above the row, the model, mode and limit of the footer, the mark that only gives the focus;
// - the tools: a phone's plus opens the floating window (the commands, an image, Docs), a computer's plus and a right click the dense menu;
// - Recent sessions by a pull up on the row and on the footer; the microphone held and released sends as spoken;
// - the switch "Input line over the prompt" off brings the classic composer and its status line back, and on again the row.
// SCREENSHOTS=<dir> saves the pictures, with the chat and the terminal side by side (`side-<phone|computer>.png`).
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { settled } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');
if (process.env.SCREENSHOTS) process.env.H5_SHOT_DIR = process.env.SCREENSHOTS; // the terminal's picture at the same scale
const kit = require('./h5-input-row-kit.cjs');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chat-row-'));
kit.useOrigin('http://localhost:4603');
const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 10000 };
const CWD = '/work/fix-login';
const GREEN = 'rgb(102, 187, 106)';
// The theme's `inputRow`: the model and the plan's usage, the effort, the rows' text, a warning (and the auto mode), the background tasks.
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

async function openPage(browser, base, { width, height, touch = false, zh = false, storage = {} }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: SHOTS ? (touch ? 3 : 2) : 1, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(zh ? { locale: 'zh-CN' } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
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
  }, { 'h5-chat-swipe-tip': '1', ...(zh ? { 'ta-lang': 'zh' } : {}), ...storage });
  await page.goto(`${base}/h5?openTerminal=local:1:t1`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().shownTarget?.terminalId === 't1' && window.H5UI.get().chat, null, WAIT);
  await page.locator('#h5-terminal .h5-chat-root').waitFor(WAIT);
  await settled(page);
  return { context, page, errors, touch, press: locator => (touch ? locator.tap() : locator.click()) };
}
const rowOn = page => page.waitForFunction(() => document.getElementById('h5-bottom')?.getAttribute('data-block') === 'chat' && document.querySelector('#h5-chat-footer .h5-chat-footer-info'), null, WAIT);
const rect = kit.rect;

// How the row looks: the same reading over a chat and over a terminal.
const lookOf = page => page.evaluate(() => {
  const input = document.getElementById('h5-translate-input');
  const i = getComputedStyle(input);
  const [f, a] = [document.getElementById('h5-translate').getBoundingClientRect(), document.getElementById('h5-terminal').getBoundingClientRect()];
  const surface = node => { for (let at = node; at; at = at.parentElement) { const c = getComputedStyle(at).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') return c; } return ''; };
  return { font: i.fontFamily, size: i.fontSize, color: i.color, hint: `${getComputedStyle(input, '::placeholder').color} ${getComputedStyle(input, '::placeholder').opacity} ${i.opacity}`, radius: getComputedStyle(document.getElementById('h5-translate')).borderRadius,
    border: getComputedStyle(document.getElementById('h5-translate')).borderTopWidth, caret: i.caretColor,
    height: f.height, end: a.right - f.right, surface: surface(input), text: input.getBoundingClientRect().left + parseFloat(i.paddingLeft) - a.left, words: input.placeholder, fits: input.scrollWidth <= input.clientWidth + 1 };
});
// The rows under and around it: the rules, the footer rows.
const frameOf = page => page.evaluate(() => {
  const bar = document.getElementById('h5-bottom');
  const b = bar.getBoundingClientRect();
  const f = document.getElementById('h5-translate').getBoundingClientRect();
  const rows = ['.h5-chat-footer-info', '.h5-chat-footer-mode'].map(name => { const node = document.querySelector(name); const r = node.getBoundingClientRect(); const s = getComputedStyle(node); return { top: r.top, height: r.height, left: r.left, right: r.right, font: s.fontFamily, size: s.fontSize, color: s.color, over: node.scrollWidth - node.clientWidth, drop: node.dataset.drop || '' }; });
  const parts = [...document.querySelectorAll('.h5-chat-footer-info > [data-part]')].map(node => { const r = node.getBoundingClientRect(); return { name: node.dataset.part, left: r.left, right: r.right }; }).filter(part => part.right > part.left);
  return { top: f.top - b.top, bar: { left: b.left, right: b.right, top: b.top, bottom: b.bottom }, formBottom: f.bottom, rows, parts, window: { width: innerWidth, height: innerHeight }, terminal: document.getElementById('h5-terminal').getBoundingClientRect().bottom };
});

async function terminalTwin(browser, view, name) {
  const { context, page } = await kit.openPage(browser, { translations: [], question: null }, { viewport: { width: view.width, height: view.height }, touch: Boolean(view.touch), storage: { ...kit.CLEAR, ...(view.zh ? { 'ta-lang': 'zh' } : {}) }, ...(view.zh ? { locale: 'zh-CN' } : {}) });
  await kit.ontoPrompt(page);
  await page.waitForTimeout(400); // the hint has faded in
  const found = { look: await lookOf(page), cell: await kit.cellOf(page) };
  if (SHOTS) { await settled(page); found.picture = path.join(SHOTS, `${name}-terminal.png`); await page.screenshot({ path: found.picture }); }
  await context.close();
  return found;
}
// Two pictures next to each other, at their own size.
async function sideBySide(browser, name, files, view) {
  if (!SHOTS) return;
  const scale = view.touch ? 3 : 2;
  const page = await browser.newPage({ viewport: { width: view.width * 2 + 24, height: view.height + 32 }, deviceScaleFactor: scale });
  const image = file => `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
  await page.setContent(`<body style="margin:0;background:#444;color:#fff;font:14px sans-serif;display:flex;gap:24px">${files.map(([title, file]) => `<div><div style="height:32px;line-height:32px">${title}</div><img src="${image(file)}" style="width:${view.width}px;display:block"></div>`).join('')}</body>`);
  await page.screenshot({ path: path.join(SHOTS, `side-${name}.png`) });
  await page.close();
}

async function look(browser, base, engine, view) {
  const { width, touch, zh } = view;
  const name = `${touch ? `phone-${width}` : 'computer'}${zh ? '-zh' : ''}`;
  engine.reset();
  const twin = await terminalTwin(browser, view, name);
  const t = await openPage(browser, base, view);
  const { page } = t;
  await rowOn(page);
  await page.mouse.move(2, 200);
  await page.evaluate(() => document.activeElement.blur());
  const seen = await lookOf(page);
  const what = `${name}: ${JSON.stringify({ chat: seen, terminal: twin.look, cell: twin.cell })}`;
  for (const key of ['font', 'size', 'color', 'hint', 'surface', 'radius', 'border', 'caret']) assert.equal(seen[key], twin.look[key], `the same ${key}, ${what}`);
  for (const key of ['height', 'text', 'end']) near(seen[key], twin.look[key], 1, `the same ${key}, ${what}`);
  near(seen.height, twin.cell, 0.6, `one terminal row high, ${what}`);
  // The mark is the chat's own: the glyph of Claude Code's prompt on two cells before the text, in the terminal's text colour; the caret is green.
  const mark = await page.evaluate(() => { const m = document.getElementById('h5-chat-prompt'); const [b, s] = [m.getBoundingClientRect(), getComputedStyle(m)]; return { text: m.textContent, color: s.color, weight: s.fontWeight, tag: m.tagName, hidden: m.getAttribute('aria-hidden'), left: b.left, right: b.right, area: document.getElementById('h5-terminal').getBoundingClientRect().left }; });
  assert.deepEqual([mark.text, mark.color, mark.weight, mark.tag, mark.hidden, seen.caret], ['\u276f\u00a0', seen.color, '400', 'SPAN', 'true', GREEN], name);
  near(mark.left - mark.area, 4, 1, `the mark at the terminal's edge, ${name}`);
  near(mark.right - mark.area, seen.text, 1, `the text follows the mark, ${name}`);
  assert.equal(seen.radius, '0px', `no rounded box, ${what}`);
  assert.equal(seen.border, '0px', `no border, ${what}`);
  assert.ok(seen.fits, `the hint fits, ${what}`);
  if (zh) assert.match(seen.words, /[\u4e00-\u9fff]/, name); else assert.match(seen.words, /^(Hold Send: new line|Enter sends, (Option|Alt)\+Enter translates)$/, name);
  const frame = await frameOf(page);
  const box = `${name}: ${JSON.stringify(frame)}`;
  near(frame.top, twin.cell, 1, `a rule of one row above, ${box}`);
  near(frame.rows[0].top - frame.formBottom, twin.cell, 1, `a rule of one row below, ${box}`);
  near(frame.rows[1].top - frame.rows[0].top, twin.cell, 1, `then two rows, ${box}`);
  for (const row of frame.rows) {
    near(row.height, twin.cell, 0.6, `a terminal row, ${box}`);
    assert.deepEqual([row.font, row.size], [seen.font, seen.size], `the terminal's font, ${box}`);
    assert.ok(row.over <= 1, `it fits, ${box}`);
  }
  frame.parts.forEach((part, i) => assert.ok(part.left >= -0.5 && part.right <= width + 0.5 && (!i || part.left >= frame.parts[i - 1].right - 0.5), `in a row, ${box}`));
  assert.ok(frame.parts[0].name === 'model' && frame.parts.some(part => part.name === 'folder'), `the model first, ${box}`);
  // The words of both rows begin under the first letter of the draft; the folder's group ends at the right end of the first row.
  const place = await page.evaluate(() => { const left = node => node.getBoundingClientRect().left; const a = left(document.getElementById('h5-terminal')); return [left(document.querySelector('.h5-chat-model-name')) - a, left(document.querySelector('.h5-chat-mode-words')) - a]; });
  for (const at of place) near(at, seen.text, 1, `under the draft's first letter, ${box}`);
  near(frame.parts.at(-1).right, frame.rows[0].right, 1, `the folder's group at the right end, ${box}`);
  // The model's line: bold, in the warm yellow of the theme, the effort lighter; the mode in Claude Code's words, dim.
  const words = await page.evaluate(() => { const of = selector => { const node = document.querySelector(selector); const s = getComputedStyle(node); return [node.textContent, s.color, s.fontWeight]; }; return { name: of('.h5-chat-model-name'), effort: of('.h5-chat-model-effort'), mode: of('#h5-chat-mode') }; });
  assert.deepEqual(words, { name: ['Sonnet 5.6', YELLOW, '700'], effort: [zh ? ' \u4e2d' : ' Medium', LIGHT, '700'], mode: [zh ? '\u2016 \u624b\u52a8\u6a21\u5f0f' : '\u2016 manual mode on', DIM, '400'] }, name);
  assert.ok(frame.bar.bottom <= frame.window.height + 0.5 && Math.abs(frame.terminal - frame.bar.top) < 1.5, `the conversation ends at the rule, ${box}`);
  assert.equal(await page.locator('.h5-chat-statusrow, #h5-chat-plus').count(), 0, `${name}: the classic composer's line and plus are gone`);
  await shot(page, `${name}-idle`);
  if (SHOTS && !zh && width !== 320) await sideBySide(browser, touch ? 'phone' : 'computer', [['Chat', path.join(SHOTS, `${name}-idle.png`)], ['Terminal', twin.picture]], view);

  // The mark gives the focus and nothing else.
  await t.press(page.locator('#h5-chat-prompt'));
  await until(() => page.evaluate(() => document.activeElement.id === 'h5-translate-input'), 'the focus in the row');
  await t.press(page.locator('#h5-chat-prompt'));
  await page.waitForTimeout(200);
  assert.deepEqual(await page.evaluate(() => [document.getElementById('h5-bottom').dataset.block, document.querySelectorAll('#h5-row-prompt').length, document.activeElement.id]), ['chat', 0, 'h5-translate-input'], `${name}: no fold`);

  // A long draft grows upward; the mark stays on its first line and the rows under it stay.
  const input = page.locator('#h5-translate-input');
  const under = async () => (await rect(page, '.h5-chat-footer-info')).top;
  const before = { under: await under(), form: await rect(page, '#h5-translate') };
  await input.fill('Look once more.\nToo tall still.\nMake it one line.');
  await until(async () => (await rect(page, '#h5-translate')).height > twin.cell * 2.5, `${name}: it grows`);
  await settled(page);
  const grown = { form: await rect(page, '#h5-translate'), mark: await rect(page, '#h5-chat-prompt'), area: await rect(page, '#h5-terminal'), bar: await rect(page, '#h5-bottom') };
  near(grown.form.height, twin.cell * 3, 1.5, `${name}: three rows`);
  near(grown.form.bottom, before.form.bottom, 1, `${name}: upward`);
  near(await under(), before.under, 1, `${name}: the footer stays`);
  near(grown.mark.top, grown.form.top, 1, `${name}: the mark on the first line`);
  assert.ok(grown.area.bottom <= grown.bar.top + 1, `${name}: the conversation stays above`);
  await shot(page, `${name}-draft`);
  await input.fill(Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n'));
  await settled(page);
  const most = await rect(page, '#h5-translate');
  assert.ok(most.height <= (view.height / 2) && (await rect(page, '#h5-bottom')).bottom <= view.height + 0.5, `${name}: at most a part of the page (${most.height})`);
  await input.fill('');
  await until(async () => Math.abs((await rect(page, '#h5-translate')).height - twin.cell) < 1, `${name}: one row again`);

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
  assert.equal(await tasks.textContent(), zh ? '3 \u4e2a\u540e\u53f0\u4efb\u52a1' : '3 background tasks');
  assert.match(await page.locator('.h5-chat-footer-mode').textContent(), zh ? /^\u25b8\u25b8 \u81ea\u52a8\u6a21\u5f0f \u00b7 3/ : /^\u25b8\u25b8 auto mode on \u00b7 3 background tasks \u00b7 /, `${name}: the order of the second row`);
  assert.deepEqual([await tasks.evaluate(node => getComputedStyle(node).color), await page.locator('#h5-chat-mode').evaluate(node => getComputedStyle(node).color)], [CYAN, WARNING], `${name}: the colours of the tasks and of the auto mode`);
  await settled(page);
  await shot(page, `${name}-tasks`);
  await t.press(tasks);
  await page.locator('#h5-chat-panel .h5-chat-panel-head').first().waitFor(WAIT);
  await settled(page);
  if (touch) await page.touchscreen.tap(width / 2, 60); else await page.locator('#h5-chat-panel-close').click();
  await page.locator('#h5-chat-panel').waitFor({ state: 'detached', ...WAIT });
  await settled(page);
  const working = await frameOf(page);
  assert.ok(working.rows.every(row => row.over <= 1 && Math.abs(row.height - twin.cell) < 0.6 && row.right <= width + 0.5), `${name}: working near the limit fits ${JSON.stringify(working)}`);
  // The longest mode while working: both rows still fit, nothing wraps or runs over the edge.
  setInfo(engine, { permission_mode: 'bypassPermissions', allow_bypass: true });
  await page.locator('#h5-chat-mode[data-mode="bypassPermissions"]').waitFor(WAIT);
  await settled(page);
  const full = await frameOf(page);
  assert.ok(await tasks.evaluate(node => node.getBoundingClientRect().right <= innerWidth && node.scrollWidth <= node.clientWidth + 1), `${name}: the count of the tasks stays whole`);
  assert.ok(full.rows.every(row => row.over <= 1 && Math.abs(row.height - twin.cell) < 0.6 && row.right <= width + 0.5), `${name}: the longest mode fits ${JSON.stringify(full)}`);
  await shot(page, `${name}-bypass`);
  setInfo(engine, { permission_mode: 'default' });
  engine.chat.tasks = [];
  engine.chat.push({ type: 'tasks', tasks: [] });
  await page.locator('#h5-chat-tasks').waitFor({ state: 'detached', ...WAIT });
  const [stop, line] = [await rect(page, '#h5-chat-stop'), await rect(page, '#h5-translate')];
  assert.ok(stop.left > width / 2 && stop.right <= width + 0.5 && Math.abs((stop.top + stop.bottom) / 2 - (line.top + line.bottom) / 2) <= 1, `${name}: Stop at the row's end ${JSON.stringify(stop)}`);
  await shot(page, `${name}-working`);
  await t.press(page.locator('#h5-chat-stop'));
  await until(() => calls(engine, '/interrupt').length === 1, 'interrupt');
  assert.equal(await page.locator('#h5-chat-stop').getAttribute('aria-label'), await page.locator('#h5-chat-stop').getAttribute('title'));

  // A request card stands on the row's rule.
  engine.chat.setState('waiting');
  engine.chat.ask(fx.PERMISSION);
  await page.locator('.h5-chat-request').waitFor(WAIT);
  await settled(page);
  const [card, bar] = [await rect(page, '.h5-chat-request'), await rect(page, '#h5-bottom')];
  near(card.bottom, bar.top, 2, `${name}: the card sits on the bottom`);
  await shot(page, `${name}-request`);
  await t.press(page.locator('.h5-chat-allow'));
  await page.locator('.h5-chat-request').waitFor({ state: 'detached', ...WAIT });
  engine.chat.setState('idle');

  // A finger: the row's own controls have 44 x 44px. The words of the footer rows stand 14px apart, as in a terminal, so each row has its own band: a control
  // is reached at its middle, on at least 44px of width and 26px of height.
  if (touch) {
    await settled(page);
    const reach = selector => page.locator(selector).evaluate(node => {
      const b = node.getBoundingClientRect();
      const [x, y] = [b.left + b.width / 2, b.top + b.height / 2];
      const own = (px, py) => { const at = document.elementFromPoint(px, py); return Boolean(at) && node.contains(at); };
      const run = (dx, dy) => { let n = 0; while (n < 60 && own(x + dx * n, y + dy * n)) n += 1; return n; };
      return { middle: own(x, y), up: run(0, -1), down: run(0, 1), left: run(-1, 0), right: run(1, 0) };
    });
    const reached = {};
    for (const selector of ['#h5-line-tools', '#h5-line-mic', '#h5-chat-mode', '#h5-chat-selector']) reached[selector] = await reach(selector);
    if (view.report) console.log(`# ${name}: reach of the bottom's controls ${JSON.stringify(reached)}`);
    for (const [selector, r] of Object.entries(reached)) assert.ok(r.middle && r.left + r.right >= 42 && r.up + r.down >= (selector.startsWith('#h5-line') ? 40 : 26), `${name}: ${selector} ${JSON.stringify(r)}`);
    // Near the row's line is on it: 12px above focuses the field. Below, the footer words keep their taps.
    await kit.tapBandChecks(page, { below: false, label: name });
  }
  // The model's menu and the mode's from the footer.
  await t.press(page.locator('#h5-chat-selector'));
  await page.locator('#h5-chat-settings #h5-chat-effort').waitFor(WAIT);
  await shot(page, `${name}-model-menu`);
  await t.press(page.locator('#h5-chat-settings [data-model="claude-opus-5-6"]'));
  await until(() => calls(engine, '/settings').some(call => call.body.model === 'claude-opus-5-6'), 'the model');
  await page.locator('#h5-chat-settings').waitFor({ state: 'detached', ...WAIT });
  await page.locator('#h5-chat-selector', { hasText: 'Opus 5.6' }).waitFor(WAIT);
  await t.press(page.locator('#h5-chat-mode'));
  await page.locator('#h5-chat-mode-menu [data-mode="acceptEdits"]').waitFor(WAIT);
  await settled(page);
  await t.press(page.locator('#h5-chat-mode-menu [data-mode="acceptEdits"]'));
  await until(() => calls(engine, '/settings').some(call => call.body.permission_mode === 'acceptEdits'), 'the mode');
  await page.locator('#h5-chat-mode', { hasText: '\u25b8\u25b8' }).waitFor(WAIT);
  await page.locator('#h5-chat-mode-menu').waitFor({ state: 'detached', ...WAIT });

  // Tools.
  const tools = page.locator('#h5-line-tools');
  await tools.waitFor(WAIT);
  if (touch) {
    await tools.tap();
    await page.locator('#h5-float-keys[data-chat] #h5-float-tools').waitFor(WAIT);
    await settled(page);
    const offered = await page.locator('#h5-float-tools [data-tool]').evaluateAll(nodes => nodes.map(node => node.dataset.tool));
    for (const id of ['image', 'slash', 'commands', 'voice', 'docs']) assert.ok(offered.includes(id), `${name}: ${id} of ${offered}`);
    await shot(page, `${name}-tools`);
    await page.locator('#h5-float-tools [data-tool="slash"]').tap();
    await page.locator('.h5-chat-command', { hasText: '/review' }).tap();
    await until(async () => (await input.inputValue()).startsWith('/review'), 'a command into the row');
    await input.fill('');
    if (!(await page.locator('#h5-float-keys').count())) await tools.tap();
    await page.locator('#h5-float-hide').tap();
    await page.locator('#h5-float-keys').waitFor({ state: 'detached', ...WAIT });
  } else {
    const menu = page.locator('#h5-chat-plus-menu .MuiMenu-paper');
    const items = ['h5-chat-add-image', 'h5-chat-commands', 'h5-chat-add-commands', 'h5-chat-add-docs', 'h5-chat-add-recent', 'h5-attention', 'h5-translate-button', 'h5-line-voice'];
    await tools.click();
    for (const id of items) await page.locator(`#${id}`).waitFor(WAIT);
    await settled(page);
    const opened = await menu.boundingBox();
    assert.ok(opened.y >= 0 && opened.y + opened.height <= view.height && opened.x >= 0 && opened.x + opened.width <= width, `${name}: the menu is on the page`);
    near((await page.locator('#h5-chat-add-docs').boundingBox()).height, 30, 1, 'dense rows');
    await shot(page, `${name}-tools`);
    await page.keyboard.press('Escape');
    await page.locator('#h5-chat-add-docs').waitFor({ state: 'hidden', ...WAIT });
    const at = await rect(page, '#h5-translate');
    await page.mouse.click(at.left + 200, (at.top + at.bottom) / 2, { button: 'right' });
    for (const id of items) await page.locator(`#${id}`).waitFor(WAIT);
    await page.keyboard.press('Escape');
    await page.locator('#h5-chat-add-docs').waitFor({ state: 'hidden', ...WAIT });
  }
  // Typing "/" offers the commands above the row.
  await input.fill('');
  await input.click();
  await input.pressSequentially('/te');
  const offered = page.locator('#h5-chat-slash-suggest');
  await offered.waitFor(WAIT);
  await settled(page);
  const list = await offered.boundingBox();
  assert.ok(list.y + list.height <= (await rect(page, '#h5-translate')).top + 1, `${name}: the list is above the row`);
  await shot(page, `${name}-slash`);
  await input.fill('');

  // Thumbnails above the row.
  await tools.click();
  const upload = page.locator(touch ? '#h5-float-tools [data-tool="image"]' : '#h5-chat-add-image');
  await upload.waitFor(WAIT);
  await settled(page);
  const chooser = page.waitForEvent('filechooser');
  await t.press(upload);
  await (await chooser).setFiles(['one.png', 'two.png'].map(file => ({ name: file, mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') })));
  await until(async () => (await page.locator('#h5-chat-images .h5-chat-image').count()) === 2, `${name}: thumbnails`);
  if (touch) await page.locator('#h5-float-hide').tap();
  await settled(page);
  const [pictures, form] = [await rect(page, '#h5-chat-images'), await rect(page, '#h5-translate')];
  assert.ok(pictures.bottom <= form.top + 0.5 && pictures.left >= 0, `${name}: the pictures are above the row`);
  near(form.height, twin.cell, 1, `${name}: the row keeps its height`);
  near(form.left, before.form.left, 0.5, `${name}: and its place`);
  await shot(page, `${name}-images`);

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

// A finger on the row: the pull up for Recent sessions, a tap, the arrow held, the microphone held.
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
  for (const selector of ['#h5-translate-input', '#h5-chat-prompt', '.h5-chat-footer-mode', '#h5-chat-selector', '#h5-chat-folder']) {
    await drag(await middle(selector), 0, -420);
    await page.waitForFunction(() => window.H5UI.get().switcher && document.querySelector('.h5-switcher-sheet'), null, { timeout: 4000 }).catch(() => assert.fail(`a pull up on ${selector} opens Recent sessions`));
    await page.waitForTimeout(450);
    if (selector === '#h5-translate-input') await shot(page, 'phone-recent');
    assert.equal(await page.locator('#h5-chat-settings').count(), 0, `${selector}: no tap`);
    await page.evaluate(() => window.H5UI.actions.closeSwitcher());
    await page.waitForFunction(() => !document.querySelector('#h5-switcher'));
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
  assert.deepEqual(await page.evaluate(() => [document.getElementById('h5-bottom').hasAttribute('data-block'), document.querySelectorAll('#h5-row-prompt, #h5-chat-prompt, #h5-chat-footer .h5-chat-footer, #h5-line-mic').length, Math.round(document.querySelector('.h5-composer').getBoundingClientRect().height)]), [false, 0, 44], 'the classic composer');
  assert.equal(await input.inputValue(), 'a draft of the first', 'the draft stays');
  await shot(page, `${name}-classic`);
  await flip();
  await rowOn(page);
  assert.equal(await input.inputValue(), 'a draft of the first', 'and with the row again');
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
    await look(browser, base, engine, { width: 320, height: 640, touch: true });
    await look(browser, base, engine, { width: 390, height: 844, touch: true, zh: true });
    await look(browser, base, engine, { width: 320, height: 640, touch: true, zh: true });
    await look(browser, base, engine, { width: 1440, height: 900, zh: true });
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
