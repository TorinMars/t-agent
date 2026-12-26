// The shared kit of the input row's browser tests (scripts/test-h5-input-block-browser.cjs: a computer; scripts/test-h5-input-row-phone-browser.cjs: a phone;
// "The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md): real headless Chromium, the API mocked, the page's real xterm on a fake
// WebSocket, Chromium's fake microphone and a fake speech service. A Claude-like footer is drawn into the real terminal (`drawFooter`).
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const root = path.resolve(__dirname, '..');
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const near = (a, b, eps, message) => assert.ok(Math.abs(a - b) <= eps, `${message}: ${a} vs ${b}`);
const pageErrors = [];
let ORIGIN = 'http://localhost:4597'; // localhost: the microphone needs a secure page; each script takes its own port (`useOrigin`)
const useOrigin = origin => { ORIGIN = origin; };

// The terminals of the one task: a Claude session and a plain shell. `server.question` is the state of the Claude session: null, 'select' or 'accept'.
// `requests`: the page's pushed activity stream (scripts/h5-activity-stream-mock.cjs) and the engine's identity, for the browser request card of the session shown;
// `server.answers` lists the answers posted to /api/browser-approvals/<id>/answer.
async function openPage(browser, server, { viewport = { width: 1280, height: 720 }, touch = false, storage = {}, reduced = false, terminal = 'Claude 1', requests = false, locale = undefined, shell = '', abort = null, scale = 0, history = 'ready $ ' } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: scale || (SHOTS ? (touch ? 3 : 2) : 1), reducedMotion: reduced ? 'reduce' : 'no-preference', ...(locale ? { locale } : {}), ...(touch ? { isMobile: true, hasTouch: true } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(saved => {
    if (window === window.top && !sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      for (const [key, value] of Object.entries(saved)) localStorage.setItem(key, value);
    }
    window.sockets = [];
    // The system keyboard of a phone: `setKeyboard(height)` makes the visual viewport that much shorter (0: the keyboard is down), as a phone reports it.
    if (window === window.top) {
      let visual = null;
      const viewport = new EventTarget();
      Object.defineProperties(viewport, { height: { get: () => visual ?? window.innerHeight }, width: { get: () => window.innerWidth }, offsetTop: { get: () => 0 }, offsetLeft: { get: () => 0 }, scale: { get: () => 1 } });
      Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
      window.setKeyboard = height => { visual = height ? window.innerHeight - height : null; viewport.dispatchEvent(new Event('resize')); };
    }
    // The page's xterm instances (`window.terms`), so a test can change a terminal's font size like the page does when its input mode changes.
    let TerminalClass;
    Object.defineProperty(window, 'Terminal', {
      configurable: true,
      get: () => TerminalClass,
      set: value => { TerminalClass = class extends value { constructor(options) { super(options); (window.terms ||= []).push(this); } }; },
    });
    window.WebSocket = class {
      constructor(url) {
        this.url = url; this.readyState = 0; this.sent = []; this.tencent = url.startsWith('wss://asr.cloud.tencent.com/'); this.speech = this.tencent || url.includes('speech.example');
        (this.speech ? (window.speech ||= []) : window.sockets).push(this);
        setTimeout(() => {
          if (this.readyState !== 0) return;
          this.readyState = 1;
          this.onopen?.();
          // Tencent Cloud accepts (or refuses) with its first message.
          if (this.tencent) this.emit(JSON.stringify({ code: window.tencentCode || 0, message: 'first answer' }));
        }, 0);
      }
      send(data) {
        this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data));
        if (this.tencent && data === '{"type":"end"}') {
          setTimeout(() => this.emit(JSON.stringify({ code: 0, result: { voice_text_str: window.lastWords, slice_type: 2, index: 0 }, final: 1 })), 150);
        }
        const reply = event => setTimeout(() => this.emit(JSON.stringify(event)), 20);
        if (this.speech && typeof data === 'string' && data.includes('run-task')) reply({ header: { event: 'task-started' } });
        // The speech service takes a moment to finish: the last words arrive after the release.
        if (this.speech && typeof data === 'string' && data.includes('finish-task')) {
          setTimeout(() => {
            if (window.lastWords) this.emit(JSON.stringify({ header: { event: 'result-generated' }, payload: { output: { sentence: { text: window.lastWords, sentence_id: 1, sentence_end: true } } } }));
            this.emit(JSON.stringify({ header: { event: 'task-finished' } }));
          }, 150);
        }
      }
      close() { this.readyState = 3; }
      emit(data) { this.onmessage?.({ data }); }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    const media = navigator.mediaDevices;
    if (media) {
      const real = media.getUserMedia.bind(media);
      media.getUserMedia = constraints => (window.denyMic ? Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' })) : real(constraints));
    }
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.resolve(), readText: () => Promise.resolve('') } });
  }, storage);
  if (requests) await page.addInitScript(activityStreamMock);
  await context.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    if (abort && abort.test(url.pathname)) return route.abort();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(url.pathname)) return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', url.pathname)) });
    if (url.pathname === '/api/remote-servers') return json([]);
    if (requests && url.pathname === '/api/system/version') return json({ engine_name: 'T01', instance_id: 'inst-t01' });
    if (requests && url.pathname.startsWith('/api/browser-approvals/') && route.request().method() === 'POST') { server.answers.push(url.pathname.split('/')[3]); return json({ id: url.pathname.split('/')[3], outcome: 'allowed', scope: 'once', by: 'page', won: true }); }
    if (url.pathname === '/api/tasks') return json([{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }]);
    if (url.pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (url.pathname === '/api/tasks/terminal-activity') {
      const kind = server.question;
      return json({ activity: kind ? { 1: { claude: 'done' } } : {}, waiting_kind: kind ? { 1: { claude: kind } } : {} });
    }
    if (url.pathname === '/api/tasks/terminal-subagents') return json({});
    if (url.pathname === '/api/tasks/1/terminals') return json([{ terminal_id: 'claude', title: 'Claude 1', agent: 'claude' }, { terminal_id: 'shell', title: 'Shell 1' }]);
    if (url.pathname === '/api/translate') { const { text } = route.request().postDataJSON(); server.translations.push(text); return json({ text: 'Translated text', translated: true }); }
    if (url.pathname === '/api/speech/token') return json(server.tencent ? { provider: 'tencent', url: 'wss://asr.cloud.tencent.com/asr/v2/1250000000?signature=s', model: '16k_zh_en' } : { url: 'wss://speech.example/ws', token: 't', model: 'm', language: 'zh' });
    if (url.pathname === '/api/translate/config') return json(server.config || { enabled: true, hasApiKey: true, review_before_send: false });
    if (url.pathname === '/api/oss/config') return json({ enabled: false });
    if (url.pathname === '/api/system/check-update' || url.pathname === '/api/system/update-status') return json({ status: 'up_to_date', local_version: '1.0.0' });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  if (touch) {
    await page.locator('.h5-task-item', { hasText: 'Fix login' }).tap();
    await page.locator('#h5-tasks .h5-terminal-main', { hasText: terminal }).tap();
    await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
  } else {
    const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: terminal });
    if (!(await row.count())) await page.locator('.h5-task-item', { hasText: 'Fix login' }).click();
    await row.click();
  }
  await page.waitForFunction(name => document.getElementById('h5-session-name').textContent === name && window.sockets.length && window.sockets.at(-1).readyState === 1 && document.querySelector('.h5-xterm:not([hidden]) .xterm-rows'), terminal);
  await page.evaluate(data => window.sockets.at(-1).emit(JSON.stringify({ type: 'history', data, cols: 80, rows: 24 })), history);
  await page.waitForTimeout(400);
  return { context, page };
}
// A plain shell's prompt with some output above it, at the bottom of the screen but one row, the cursor shown after the prompt (and `draft`, text typed into
// the shell's own line). -> the rows under the prompt row; the prompt is 16 cells wide (`SHELL_PROMPT`).
const SHELL_PROMPT = 'user@host app % ';
const drawShell = (page, draft = '') => page.evaluate(([prompt, text]) => new Promise(done => {
  const term = window.terms.at(-1);
  const rows = ['$ ls', 'README.md  build.log', prompt + text];
  term.write(`\x1b[2J\x1b[${term.rows - rows.length};1H${rows.join('\r\n')}\x1b[?25h`, () => done(1));
}), [SHELL_PROMPT, draft]);
// The command of the drawn shell runs: the cursor leaves the prompt for an empty row and its output.
const runCommand = page => page.evaluate(() => new Promise(done => window.terms.at(-1).write('\r\ncompiling...\r\n', done)));

const rect = (page, selector) => page.evaluate(sel => {
  const node = document.querySelector(sel);
  if (!node) return null;
  const r = node.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
}, selector);
const area = page => rect(page, '#h5-terminal');
// The geometry of the block or box against the terminal area: the distance of its bottom edge from the area's bottom, and its box.
async function place(page) {
  const [a, b] = [await area(page), await rect(page, '#h5-bottom')];
  return { a, b, bottom: a.bottom - b.bottom, mode: await page.evaluate(() => document.getElementById('h5-bottom').getAttribute('data-block')) };
}
const sentOf = page => page.evaluate(() => window.sockets.at(-1).sent);
const resizesOf = page => page.evaluate(() => window.sockets.at(-1).sent.map(item => { try { return JSON.parse(item); } catch { return null; } }).filter(item => item && item.type === 'resize'));
const focusOf = page => page.evaluate(() => {
  const a = document.activeElement;
  if (!a || a === document.body) return 'none';
  if (a.id === 'h5-translate-input') return 'field';
  if (a.closest('.h5-xterm')) return 'terminal';
  return a.id || a.tagName;
});
// With H5_SHOT_DIR: the page, and a close-up of the row with the terminal rows around it (`-row`), at the real size (2x; a phone 3x).
const shot = async (page, name) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `input-line-${name}.png`) });
  const clip = await page.evaluate(() => {
    const bar = document.getElementById('h5-bottom');
    const box = document.getElementById('h5-terminal');
    if (!bar || !box || !bar.hasAttribute('data-block')) return null;
    const b = bar.getBoundingClientRect();
    const a = box.getBoundingClientRect();
    const top = Math.max(0, b.top - 48);
    return { x: a.left, y: top, width: Math.min(a.width, 520), height: Math.min(window.innerHeight, b.bottom + 56) - top };
  });
  if (clip && clip.height > 0) await page.screenshot({ path: path.join(SHOTS, `input-line-${name}-row.png`), clip });
};
// A Claude-like prompt in the real terminal: a top rule, the "❯" row and a bottom rule, with some output around them. `first`: the row (from 1) of the top rule.
// As Claude Code does, every drawing leaves the cursor shown on the prompt row, and a screen in the prompt's place hides it (measured: "Finding the program's input
// line" in docs/design/page-terminal-and-bottom-bar.md).
const drawPrompt = (page, first) => page.evaluate(top => {
  const term = window.terms.at(-1);
  const rule = '\u2500'.repeat(term.cols - 1);
  term.write(`\x1b[${top - 4};1H\u25cf I checked the list page. Two things make each row tall.\x1b[${top - 2};1H\u25cf Done. Every row is now one line high.\x1b[${top};1H${rule}\x1b[${top + 1};1H\u276f \x1b[2mXX\x1b[0m\x1b[${top + 2};1H${rule}\x1b[${top + 3};1H  \x1b[33mauto mode on\x1b[0m\x1b[?25h\x1b[${top + 1};3H`);
}, first);
// The drawn rows of the shown terminal: { top, cell, count, left }.
const screenOf = page => page.evaluate(() => { const r = document.querySelector('.h5-xterm:not([hidden]) .xterm-screen').getBoundingClientRect(); const count = window.terms.at(-1).rows; return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, cell: r.height / count, count }; });
const onRow = (screen, y) => Math.abs((y - screen.top) / screen.cell - Math.round((y - screen.top) / screen.cell)) * screen.cell;
// A draft of several lines hides the terminal where its text is. Over the prompt the row's own opaque box covers the text's cells, one program row per line, and
// the marker's button stays on the program's row (the last one).
const columnCovered = page => page.evaluate(() => {
  const bar = document.getElementById('h5-bottom');
  const mark = document.getElementById('h5-row-prompt');
  const form = document.getElementById('h5-translate').getBoundingClientRect();
  const at = mark.getBoundingClientRect();
  const line = at.height;
  const inRow = (x, y) => { const hit = document.elementFromPoint(x, y); return Boolean(hit) && bar.contains(hit); };
  const colour = getComputedStyle(bar).backgroundColor;
  const box = bar.getBoundingClientRect();
  return inRow(box.left + 3, form.top + line * 1.5) && inRow(box.left + 3, form.bottom - line / 2) && Math.abs(at.bottom - form.bottom) <= 1 && colour !== 'transparent' && colour !== 'rgba(0, 0, 0, 0)' && Math.abs(box.height - form.height) < 1.5;
});
// What a pointer meets around the row over the prompt: left of its text (the program's marker), and on the rows above and below it, 20px in from its left edge
// (the tap areas of the controls at the right end reach further). 'terminal', 'mark' (the button on the program's marker) or 'row'.
const around = page => page.evaluate(() => {
  const box = document.getElementById('h5-bottom').getBoundingClientRect();
  const screen = document.querySelector('.h5-xterm:not([hidden]) .xterm-screen').getBoundingClientRect();
  const cell = screen.height / window.terms.at(-1).rows;
  const what = (x, y) => { const node = document.elementFromPoint(x, y); return !node ? '' : node.closest('#h5-row-prompt') ? 'mark' : node.closest('#h5-bottom') ? 'row' : node.closest('.h5-xterm') ? 'terminal' : node.id || node.tagName; };
  return { left: what(box.left - 3, box.bottom - cell / 2), above: what(box.left + 20, box.top - cell / 2), below: what(box.left + 20, box.bottom + cell / 2) };
});
const CLEAR = { 'h5-mouse-handle': JSON.stringify({ x: 1, y: 0.2 }), 'h5-chat-swipe-tip': '1' }; // the mouse handle high up, away from the prompt row; the tip about the swipe was seen
// Claude Code's footer as version 2.1.357 draws it, at the bottom of the screen: a rule, the "❯" row (a no-break space after it), a rule, two status rows and, with
// background agents, an empty row and one row for "main" and each agent. Returns the rows under the prompt row.
const drawFooter = (page, agents) => page.evaluate(count => new Promise(done => {
  const term = window.terms.at(-1);
  const rule = '\u2500'.repeat(term.cols - 1);
  const under = [rule, '  F5.2 H \u2022 55%', `  \u23f5\u23f5 auto mode on${count ? ` \u00b7 ${count} background tasks \u00b7 \u2193 to manage` : ''}`,
    ...(count ? ['', '  \u25cf main', ...Array.from({ length: count }, (_, i) => `  \u25cb general-purpose  Reading test helpers ${i + 1}      2m 15s \u00b7 \u2193 202.9k tokens`)] : [])];
  const rows = ['\u276f The service restarted, look again.', '', '\u25cf I checked the list page. Every row is now one line high.', '', '\u2500'.repeat(term.cols - 20) + ' Layout tidy-up \u2500\u2500', '\u276f\u00a0', ...under];
  term.write(`\x1b[2J\x1b[${term.rows - rows.length + 1};1H${rows.join('\r\n')}\x1b[?25h\x1b[${term.rows - under.length};3H`, () => done(under.length));
}), agents);
// A screen Claude Code puts in the prompt's place (made-up background tasks): a list with a "❯" selection mark on one line and no rules around it.
const drawList = page => page.evaluate(() => new Promise(done => {
  const rows = ['  Background tasks', '  2 active shells', '', '\u276f npm run dev (running)', '  npm run watch (running)', '', '  \u2191/\u2193 to select \u00b7 Enter to view \u00b7 Esc to close'];
  window.terms.at(-1).write(`\x1b[?25l\x1b[2J\x1b[${window.terms.at(-1).rows - rows.length + 1};1H${rows.join('\r\n')}`, done);
}));
// The older boxed input of Claude Code at the bottom of the screen. -> the rows under the ">" row.
const drawBoxed = page => page.evaluate(() => new Promise(done => {
  const term = window.terms.at(-1);
  const line = '\u2500'.repeat(30);
  const rows = ['\u25cf Done.', '', `\u256d${line}\u256e`, `\u2502 > ${' '.repeat(27)}\u2502`, `\u2570${line}\u256f`, '  ? for shortcuts'];
  term.write(`\x1b[2J\x1b[${term.rows - rows.length + 1};1H${rows.join('\r\n')}\x1b[?25h\x1b[${term.rows - 2};5H`, () => done(2));
}));
// A question of Claude's at the bottom of the screen (made-up text) with the highlight on its free-text option (`field`: the cursor shown where the field's
// text begins, column 7) or on another one (the cursor hidden). -> the rows under the field's row.
const drawDialog = (page, field) => page.evaluate(on => new Promise(done => {
  const term = window.terms.at(-1);
  const mark = chosen => (chosen ? '\u276f' : ' ');
  const rows = ['\u2500'.repeat(term.cols - 1), '  Ask \u00b7 A or B', '', `  ${mark(!on)} 1. A`, '    2. B', `  ${mark(on)} 3. \x1b[2mType something else\x1b[22m`, '', '  \u2191/\u2193 to navigate \u00b7 esc to cancel'];
  const top = term.rows - rows.length + 1;
  term.write(`\x1b[?25l\x1b[2J\x1b[${top};1H${rows.join('\r\n')}${on ? `\x1b[${top + 5};8H\x1b[?25h` : `\x1b[${top + 3};3H`}`, () => done(2));
}), field);
// The row stands on the terminal row that has `under` rows of the screen below it (folded, the button on the marker too).
const onPrompt = (page, under) => page.waitForFunction(count => {
  const rows = document.querySelector('.h5-xterm:not([hidden]) .xterm-rows').children;
  return Math.abs(document.getElementById('h5-bottom').getBoundingClientRect().bottom - rows[rows.length - 1 - count].getBoundingClientRect().bottom) < 0.1;
}, under, { timeout: 4000 });
// A dialog's free-text field takes the row: the prompt's draft is set aside, the field's text goes to the terminal with Enter, and the draft is back with the
// prompt. `ask(kind)`: Claude's question as the page's activity says it; `gone()`: checked while the highlight is elsewhere.
async function dialogField(page, { ask, gone = async () => {} }) {
  const field = () => page.locator('#h5-translate-input');
  const under = await drawFooter(page, 0);
  await modeIs(page, 'open');
  await onPrompt(page, under);
  await field().click();
  await page.keyboard.type('the prompt draft');
  await ask('select');
  await drawDialog(page, false);
  await modeIs(page, 'none');
  await gone();
  const below = await drawDialog(page, true);
  await modeIs(page, 'open');
  await onPrompt(page, below);
  await inputIs(page, '');
  const screen = await screenOf(page);
  const cell = (screen.right - screen.left) / await page.evaluate(() => window.terms.at(-1).cols);
  assert.ok(Math.abs((await rect(page, '#h5-bottom')).left - (screen.left + 7 * cell)) < 1, 'the row begins where the field does');
  // Only the field's cells are covered: the option's number, the other options, the dialog's frame and footer are the terminal's, and there is no mark.
  assert.deepEqual(await around(page), { left: 'terminal', above: 'terminal', below: 'terminal' });
  assert.equal(await page.locator('#h5-row-prompt').count(), 0, 'no button over a dialog');
  await shot(page, `dialog-field-${await page.evaluate(() => window.innerWidth)}`);
  await field().click();
  await page.keyboard.type('my own answer');
  const before = (await sentOf(page)).length;
  await page.keyboard.press('Enter'); // send as typed
  await page.waitForFunction(count => window.sockets.at(-1).sent.slice(count).includes('\r'), before, { timeout: 4000 });
  assert.deepEqual((await sentOf(page)).slice(before).filter(item => !item.startsWith('{')), ['my own answer', '\r'], 'the text and Enter, nothing else');
  await inputIs(page, '');
  await drawDialog(page, false);
  await modeIs(page, 'none');
  await gone();
  await ask(null);
  const again = await drawFooter(page, 0);
  await modeIs(page, 'open');
  await onPrompt(page, again);
  await inputIs(page, 'the prompt draft');
  near((await rect(page, '#h5-bottom')).left, screen.left + 2 * cell, 1, 'back over the prompt');
}
const openMenu = async page => {
  const box = await rect(page, '#h5-translate');
  await page.mouse.click(box.left + 120, box.bottom - box.height / (box.height > 20 ? 3 : 2), { button: 'right' });
  await page.locator('#h5-translate-button').waitFor({ state: 'visible' });
};
const inputIs = (page, value) => page.waitForFunction(want => document.getElementById('h5-translate-input').value === want, value, { timeout: 5000 });
const caption = page => page.evaluate(() => document.querySelector('.h5-ib-caption')?.textContent || '');
const settle = page => page.waitForFunction(() => document.getAnimations().every(animation => !animation.id.startsWith('h5-motion:input-block')), null, { timeout: 3000 });
const modeIs = (page, mode) => page.waitForFunction(value => document.getElementById('h5-bottom').getAttribute('data-block') === value, mode, { timeout: 4000 });
const claudeOn = page => page.waitForFunction(() => document.getElementById('h5-bottom').hasAttribute('data-block'), null, { timeout: 5000 });
// The terminal's real row height (what Claude Code's own three-row prompt box is built from): the height of a row of the shown xterm.
const cellOf = page => page.evaluate(() => document.querySelector('.h5-xterm:not([hidden]) .xterm-rows > div').getBoundingClientRect().height);
const centre = r => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
const reload = async (page, terminal = 'Claude 1') => {
  await page.reload();
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: terminal });
  if (!(await row.count())) await page.locator('.h5-task-item', { hasText: 'Fix login' }).click();
  await row.click();
  await page.waitForFunction(() => window.sockets.length && window.sockets.at(-1).readyState === 1 && document.querySelector('.h5-xterm:not([hidden]) .xterm-rows'));
  await page.evaluate(() => window.sockets.at(-1).emit(JSON.stringify({ type: 'history', data: 'ready $ ', cols: 80, rows: 24 })));
  await page.waitForTimeout(400);
};

// The browser request card of the session shown: pushes requests of the Claude session to the page's activity stream and checks where the card sits against the bar.
// `check(label, bottom, { overlap })`: pushes a fresh request, then asserts the card is inside the terminal area, (without `overlap`) does not meet the bar, that the middle of
// each of its buttons (and, without `overlap`, of each control of the bar) hits that element, that its bottom edge is `bottom`px from the area's bottom when given, and
// answers it with a real click on Allow once.
const STREAM = '/api/tasks/terminal-activity/stream';
function cardKit(page, server) {
  let serial = 0;
  const request = () => ({
    id: `ap_card_${++serial}`, engine_id: 'inst-t01', kind: 'action', risk: 'send', task_id: '1', terminal_id: 'claude',
    session: { name: 'claude-1', task_title: 'Fix login', agent: 'claude' }, action: { verb: 'click', name: 'Send invoice', n: null, http_method: null, why: 'text' },
    site: 'acme.example', to_site: null, cause: null, created_at: Date.now(), expires_at: Date.now() + 300000, answers: ['deny', 'allow_once', 'allow_always'],
  });
  const push = list => page.waitForFunction(([path, requests]) => window.activityStream && window.activityStream.push(path, { activity: {}, subagents: {}, waiting_kind: {}, browser_requests: requests }), [STREAM, list], { timeout: 8000 });
  const meet = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
  async function check(label, bottom = null, { overlap = false } = {}) {
    await push([request()]);
    await page.locator('#h5-session-request .h5-browser-request').waitFor({ timeout: 8000 });
    await page.waitForTimeout(250);
    const seen = await page.evaluate(() => {
      const r = node => { const b = node.getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom }; };
      const hits = node => { const b = node.getBoundingClientRect(); const top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return Boolean(top && (top === node || node.contains(top))); };
      const spot = document.getElementById('h5-session-request');
      const bar = document.getElementById('h5-bottom');
      const buttons = [...spot.querySelectorAll('.h5-browser-request-button')];
      const inside = bar.getBoundingClientRect();
      const controls = [...bar.querySelectorAll('button, label, textarea')].filter(node => { const b = node.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(node).visibility !== 'hidden' && b.left >= inside.left - 1 && b.right <= inside.right + 1 && b.top >= inside.top - 1 && b.bottom <= inside.bottom + 1; }); // what is really drawn in the block or box
      return { area: r(document.getElementById('h5-terminal')), card: r(spot), bar: r(bar), mode: bar.getAttribute('data-block'), buttons: buttons.length, buttonsHit: buttons.every(hits), controls: controls.length, controlsHit: controls.every(hits), missed: controls.filter(node => !hits(node)).map(node => node.id || node.className), over: spot.style.zIndex };
    });
    const where = JSON.stringify(seen);
    assert.ok(seen.card.left >= seen.area.left - 0.5 && seen.card.right <= seen.area.right + 0.5 && seen.card.top >= seen.area.top - 0.5 && seen.card.bottom <= seen.area.bottom + 0.5, `${label}: the card is inside the terminal area ${where}`);
    assert.equal(seen.buttons, 3, `${label}: the card has its three buttons`);
    assert.ok(seen.buttonsHit, `${label}: the middle of every button of the card hits that button ${where}`);
    if (!overlap) {
      assert.ok(!meet(seen.card, seen.bar), `${label}: the card and the ${seen.mode} bar do not overlap ${where}`);
      assert.ok(seen.controlsHit && seen.controls > 0, `${label}: the middle of every control of the bar hits that control (${seen.controls}) ${where}`);
    }
    if (bottom !== null) near(seen.area.bottom - seen.card.bottom, bottom, 0.5, `${label}: the card's bottom edge`);
    await shot(page, `request-${label.replace(/\W+/g, '-')}`);
    const before = server.answers.length;
    await page.locator('#h5-session-request .h5-browser-request-button[data-answer="allow_once"]').click();
    await page.waitForTimeout(150);
    assert.equal(server.answers.length, before + 1, `${label}: a real click on Allow once posts one answer`);
    await push([]);
    await page.locator('#h5-session-request').waitFor({ state: 'detached', timeout: 5000 });
    return seen;
  }
  return { request, push, check };
}

// Draws Claude's footer at the bottom of the screen: our row comes by itself and lies on the prompt row. Returns the row's top edge.
async function ontoPrompt(page, agents = 0) {
  await claudeOn(page);
  const under = await drawFooter(page, agents);
  await modeIs(page, 'open');
  await onPrompt(page, under);
  await settle(page);
  return (await rect(page, '#h5-bottom')).top;
}
// Waits until the focus is where it should be ('field', 'terminal', 'none' or an id), then says so; a focus that moves a tick later is not a failure.
async function focusIs(page, want, message) {
  await page.waitForFunction(value => {
    const a = document.activeElement;
    const now = !a || a === document.body ? 'none' : a.id === 'h5-translate-input' ? 'field' : a.closest('.h5-xterm') ? 'terminal' : a.id || a.tagName;
    return now === value;
  }, want, { timeout: 3000 }).catch(() => {});
  assert.equal(await focusOf(page), want, message);
}
// `args`: more of Chromium's switches.
const launch = (args = []) => chromium.launch({ headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', ...args], ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
// The button on the prompt mark (it lies on the program's own marker and draws nothing): whose input the row is, and its box.
const promptOf = page => page.evaluate(() => {
  const node = document.getElementById('h5-row-prompt');
  if (!node) return null;
  const r = node.getBoundingClientRect();
  const style = getComputedStyle(node);
  return { owner: node.dataset.owner || '', color: style.color, background: style.backgroundColor, text: node.textContent, label: node.getAttribute('aria-label'), left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, hidden: style.visibility === 'hidden' };
});
// In touch input mode a tap 12px above and below the input line's cell is a tap on the line (the tap band, Terminal.jsx `BottomArea`): nothing is drawn there.
// A vertical drag from the band is no tap. -> nothing; the field is left without the focus.
async function tapBandChecks(page, { below = true, label = '' } = {}) {
  const line = await rect(page, '#h5-translate');
  const x = line.left + 40;
  const blur = async () => { await page.evaluate(() => document.activeElement.blur()); await focusIs(page, 'none'); };
  for (const y of [line.top - 12, ...(below ? [line.bottom + 12] : [])]) {
    await blur();
    await page.touchscreen.tap(x, y);
    await focusIs(page, 'field', `${label}: a tap ${y < line.top ? 'above' : 'below'} the line`);
  }
  await blur();
  const client = await page.context().newCDPSession(page);
  const y = line.top - 12;
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let step = 1; step <= 6; step++) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - step * 12 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await client.detach();
  await page.waitForTimeout(200);
  assert.equal(await focusOf(page), 'none', `${label}: a drag from the band is no tap`);
}
// A draft of `lines` lines over the prompt: the lines it adds cover the whole width, under the row's own rule; the input's row keeps the program's mark; a
// shorter draft gives the rows back. -> nothing; the box is left empty.
async function grownChecks(page, counts, { label = '', shoot = null } = {}) {
  const screen = await screenOf(page);
  const look = () => page.evaluate(() => {
    const bar = document.getElementById('h5-bottom');
    const box = bar.getBoundingClientRect();
    const drawn = document.querySelector('.h5-xterm:not([hidden]) .xterm-screen').getBoundingClientRect();
    const cell = drawn.height / window.terms.at(-1).rows;
    const what = (x, y) => { const node = document.elementFromPoint(x, y); return !node ? '' : node.closest('#h5-row-prompt') ? 'mark' : node.closest('#h5-bottom') ? 'row' : node.closest('.h5-xterm') ? 'terminal' : node.id || node.tagName; };
    const rows = Math.round(box.height / cell);
    const added = [];
    for (let i = 0; i < rows - 1; i += 1) added.push(what(drawn.left + 3, box.top + (i + 0.5) * cell).replace('mark', 'row')); // (in touch input mode the clear button's 44px area reaches up into them)
    const rule = getComputedStyle(bar, '::before');
    return { rows, added, input: what(drawn.left + 3, box.bottom - cell / 2), rule: what(drawn.left + 3, box.top - cell / 2).replace('mark', rows === 1 ? 'terminal' : 'row'), above: what(drawn.left + 3, box.top - 1.5 * cell), drawsRule: rule.content !== 'none' && rule.backgroundImage.includes('gradient'), grown: bar.getAttribute('data-grown') };
  });
  const fill = async count => {
    await page.locator('#h5-translate-input').fill(Array.from({ length: count }, (_, i) => `line ${i + 1}`).join('\n'));
    await page.waitForFunction(({ n, cell }) => Math.abs(document.getElementById('h5-bottom').getBoundingClientRect().height - n * cell) < 1.5, { n: count, cell: screen.cell });
    await page.waitForFunction(on => document.getElementById('h5-bottom').hasAttribute('data-grown') === on, count > 1);
  };
  for (const count of counts) {
    await fill(count);
    assert.deepEqual(await look(), { rows: count, added: Array(count - 1).fill('row'), input: 'mark', rule: 'row', above: 'terminal', drawsRule: true, grown: 'prompt' }, `${label}: ${count} lines`);
    if (shoot) await shoot(count);
  }
  await fill(1);
  assert.deepEqual(await look(), { rows: 1, added: [], input: 'mark', rule: 'terminal', above: 'terminal', drawsRule: false, grown: null }, `${label}: the rows are the terminal's again`);
  await page.locator('#h5-translate-input').fill('');
}
module.exports = { SHELL_PROMPT, drawShell, runCommand, grownChecks, tapBandChecks, ontoPrompt, focusIs, SHOTS, CLEAR, columnCovered, around, STREAM, near, pageErrors, useOrigin, openPage, rect, area, place, sentOf, resizesOf, focusOf, shot, drawPrompt, screenOf, onRow, drawFooter, drawBoxed, drawDialog, dialogField, drawList, onPrompt, openMenu, inputIs, caption, settle, modeIs, claudeOn, cellOf, centre, reload, cardKit, launch, promptOf };
