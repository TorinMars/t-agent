// The input line on the left edge (Terminal.jsx, InputLine.jsx, scripts/h5-shell/input-block.mjs; "The input block on the left edge" in
// docs/design/page-terminal-and-bottom-bar.md) in real headless Chromium with a real mouse and keyboard, the API mocked, the page's real xterm on a fake WebSocket,
// Chromium's fake microphone and a fake speech service.
// On a computer (1280 x 720, no touch) in a Claude terminal: the bottom input bar is not drawn; a handle one terminal row high sits in the 24px gutter; a click opens
// the draft as exactly one row of the terminal, on a row of its grid, over Claude's prompt row, with no button in it but the mic; typing and sending keep it open; a
// draft grows a row per line upward; Esc and the handle fold it; the line follows the "❯" row of Claude's footer as it moves (stays when scrolled back), a drag turns that off
// and the menu turns it on; the handle drags it, snapped to the rows, stored and kept over a reload; the right click has the tools;
// the mic held records and its release sends (far from the icon: not), Ctrl+' records hands-free; a blocked microphone is told in the line; the mouse handle, Claude's
// question, the browser request card; a shell, a touch screen, a narrow window and the switch off keep the bar; no PTY resize. H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://localhost:4597'; // localhost: the microphone needs a secure page
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const PLACE = 'h5-input-block-place';
const near = (a, b, eps, message) => assert.ok(Math.abs(a - b) <= eps, `${message}: ${a} vs ${b}`);
const pageErrors = [];

// The terminals of the one task: a Claude session and a plain shell. `server.question` is the state of the Claude session: null, 'select' or 'accept'.
// `requests`: the page's pushed activity stream (scripts/h5-activity-stream-mock.cjs) and the engine's identity, for the browser request card of the session shown;
// `server.answers` lists the answers posted to /api/browser-approvals/<id>/answer.
async function openPage(browser, server, { viewport = { width: 1280, height: 720 }, touch = false, storage = {}, reduced = false, terminal = 'Claude 1', requests = false } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: SHOTS ? 2 : 1, reducedMotion: reduced ? 'reduce' : 'no-preference', ...(touch ? { isMobile: true, hasTouch: true } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(saved => {
    if (window === window.top && !sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      for (const [key, value] of Object.entries(saved)) localStorage.setItem(key, value);
    }
    window.sockets = [];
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
  await page.evaluate(() => window.sockets.at(-1).emit(JSON.stringify({ type: 'history', data: 'ready $ ', cols: 80, rows: 24 })));
  await page.waitForTimeout(400);
  return { context, page };
}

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
const stored = page => page.evaluate(key => localStorage.getItem(key), PLACE);
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `input-line-${name}.png`) }); } };
// A Claude-like prompt in the real terminal: a top rule, the "❯" row and a bottom rule, with some output around them. `first`: the row (from 1) of the top rule.
const drawPrompt = (page, first) => page.evaluate(top => {
  const term = window.terms.at(-1);
  const rule = '\u2500'.repeat(term.cols - 1);
  term.write(`\x1b[${top - 4};1H\u25cf I checked the list page. Two things make each row tall.\x1b[${top - 2};1H\u25cf Done. Every row is now one line high.\x1b[${top};1H${rule}\x1b[${top + 1};1H\u276f \x1b[2mXX\x1b[0m\x1b[${top + 2};1H${rule}\x1b[${top + 3};1H  \x1b[33mauto mode on\x1b[0m`);
}, first);
// The drawn rows of the shown terminal: { top, cell, count, left }.
const screenOf = page => page.evaluate(() => { const r = document.querySelector('.h5-xterm:not([hidden]) .xterm-screen').getBoundingClientRect(); const count = window.terms.at(-1).rows; return { top: r.top, bottom: r.bottom, left: r.left, cell: r.height / count, count }; });
const onRow = (screen, y) => Math.abs((y - screen.top) / screen.cell - Math.round((y - screen.top) / screen.cell)) * screen.cell;
const handle = '#h5-input-block-show';
const CLEAR = { 'h5-mouse-handle': JSON.stringify({ x: 1, y: 0.2 }) }; // the mouse handle high up, away from the prompt row
// Draws the prompt near the bottom: the line follows it by itself and stands on the "❯" row. Returns that row's top edge.
async function ontoPrompt(page) {
  const screen = await screenOf(page);
  await drawPrompt(page, screen.count - 6);
  const top = screen.top + (screen.count - 6) * screen.cell;
  await page.waitForFunction(want => Math.abs(document.getElementById('h5-bottom').getBoundingClientRect().top - want) < 0.8, top, { timeout: 4000 });
  return top;
}
// Claude Code's footer as version 2.1.357 draws it, at the bottom of the screen: a rule, the "❯" row (a no-break space after it), a rule, two status rows and, with
// background agents, an empty row and one row for "main" and each agent. Returns the rows under the prompt row.
const drawFooter = (page, agents) => page.evaluate(count => new Promise(done => {
  const term = window.terms.at(-1);
  const rule = '\u2500'.repeat(term.cols - 1);
  const under = [rule, '  F5.2 H \u2022 55%', `  \u23f5\u23f5 auto mode on${count ? ` \u00b7 ${count} background tasks \u00b7 \u2193 to manage` : ''}`,
    ...(count ? ['', '  \u25cf main', ...Array.from({ length: count }, (_, i) => `  \u25cb general-purpose  Reading test helpers ${i + 1}      2m 15s \u00b7 \u2193 202.9k tokens`)] : [])];
  const rows = ['\u276f The service restarted, look again.', '', '\u25cf I checked the list page. Every row is now one line high.', '', '\u2500'.repeat(term.cols - 20) + ' Layout tidy-up \u2500\u2500', '\u276f\u00a0', ...under];
  term.write(`\x1b[2J\x1b[${term.rows - rows.length + 1};1H${rows.join('\r\n')}`, () => done(under.length));
}), agents);
// The line stands on the row that has `under` rows of the screen below it (folded, its handle too).
const onPrompt = (page, under) => page.waitForFunction(count => {
  const screen = document.querySelector('.h5-xterm:not([hidden]) .xterm-screen').getBoundingClientRect();
  const cell = screen.height / window.terms.at(-1).rows;
  return Math.abs(document.getElementById('h5-bottom').getBoundingClientRect().bottom - (screen.bottom - count * cell)) < 0.8;
}, under, { timeout: 4000 });
const followItem = page => page.locator('#h5-line-follow');
const following = page => page.evaluate(() => localStorage.getItem('h5-input-block-follow'));
const openMenu = async page => {
  const box = await rect(page, '#h5-translate');
  await page.mouse.click(box.left + 120, box.bottom - box.height / (box.height > 20 ? 3 : 2), { button: 'right' });
  await page.locator('#h5-line-collapse').waitFor({ state: 'visible' });
};
const inputIs = (page, value) => page.waitForFunction(want => document.getElementById('h5-translate-input').value === want, value, { timeout: 5000 });
const caption = page => page.evaluate(() => document.querySelector('.h5-ib-caption')?.textContent || '');
const settle = page => page.waitForFunction(() => document.getAnimations().every(animation => !animation.id.startsWith('h5-motion:input-block')), null, { timeout: 3000 });
const modeIs = (page, mode) => page.waitForFunction(value => document.getElementById('h5-bottom').getAttribute('data-block') === value, mode, { timeout: 4000 });
const claudeOn = page => page.waitForFunction(() => document.getElementById('h5-bottom').hasAttribute('data-block'), null, { timeout: 5000 });
const handleShown = page => page.waitForFunction(() => document.getElementById('h5-mouse-handle')?.style.display === 'block', null, { timeout: 5000 });
async function dragFrom(page, from, dy, { steps = 8 } = {}) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + dy, { steps });
  await page.mouse.up();
}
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

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'], ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ── 1280 x 720, a mouse: folded, open, typing, sending, folding ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { storage: CLEAR });
      assert.equal(await page.evaluate(() => document.documentElement.dataset.input), 'pointer', 'a mouse and no touch screen is the pointer mode');
      await claudeOn(page);
      await handleShown(page);
      await modeIs(page, 'collapsed');
      const screen = await screenOf(page);

      // Folded: the handle alone, 20px wide, one terminal row (at least 16px), in the 24px gutter, on a row of the grid, no surface.
      const collapsed = await place(page);
      near(collapsed.b.width, 20, 0.5, 'the folded handle is 20px wide');
      near(collapsed.b.height, screen.cell, 0.6, 'and one row high');
      near(collapsed.b.left, collapsed.a.left, 0.5, 'docked to the terminal area\'s left edge');
      near(collapsed.bottom, 96, screen.cell, 'about 96px above the bottom by default');
      assert.ok(onRow(screen, collapsed.b.bottom) < 0.6, `on a row edge (${onRow(screen, collapsed.b.bottom)})`);
      await ontoPrompt(page);
      const promptBottom = (await place(page)).bottom;
      const layout = await page.evaluate(() => {
        const app = document.getElementById('h5-app').getBoundingClientRect();
        const box = document.getElementById('h5-terminal').getBoundingClientRect();
        const term = document.querySelector('.h5-xterm:not([hidden])').getBoundingClientRect();
        const bar = document.getElementById('h5-bottom');
        const style = getComputedStyle(bar);
        return { appBottom: app.bottom, areaBottom: box.bottom, gutter: term.left - box.left, termHeight: term.height, boxHeight: box.height, position: style.position, shadow: style.boxShadow, surface: style.backgroundColor,
          fieldHeight: document.getElementById('h5-translate').getBoundingClientRect().height, tools: getComputedStyle(document.getElementById('h5-actions')).visibility,
          keys: document.querySelectorAll('#h5-keys').length };
      });
      near(layout.areaBottom, layout.appBottom, 0.5, 'no bottom bar: the terminal area reaches the bottom of the page');
      near(layout.gutter, 24, 0.5, 'the terminal keeps a 24px gutter on its left');
      near(layout.termHeight, layout.boxHeight - 6, 1, 'the terminal has the full height of its box');
      assert.equal(layout.position, 'absolute', 'the bar floats over the terminal and reserves nothing');
      assert.equal(layout.shadow, 'none', 'no elevation');
      assert.equal(layout.surface, 'rgba(0, 0, 0, 0)', 'no surface of its own');
      assert.equal(layout.fieldHeight, 0, 'the draft box is hidden with no height, not display none');
      assert.equal(layout.tools, 'hidden', 'the tools are not shown');
      const show = page.locator(handle);
      const folded = await rect(page, handle);
      near(folded.width, 20, 0.5, 'the handle is 20px wide');
      near(folded.height, Math.max(16, screen.cell), 0.6, 'and at least 16px high');
      assert.equal(await show.getAttribute('aria-label'), 'Show the input box');
      assert.equal(await show.getAttribute('title'), 'Show the input box (Ctrl+;)\nRight-click the line for tools');
      assert.equal(await page.locator('.h5-ib-dot').count(), 0, 'no dot without a draft');
      await shot(page, 'folded');

      const before = (await resizesOf(page)).length;
      assert.ok(before >= 1, 'the mode turning on resized the terminal');

      // A click on the handle opens one row: from the gutter to the right edge, in the terminal's colours and font, the focus in it.
      await show.click();
      assert.ok(await page.evaluate(() => document.getAnimations().some(animation => animation.id === 'h5-motion:input-block-open')), 'the line slides and fades in');
      await modeIs(page, 'open');
      await settle(page);
      const open = await place(page);
      near(open.b.left, open.a.left, 0.5, 'the open box starts at the handle');
      near(open.b.right, open.a.right, 0.5, 'and goes to the right edge of the terminal area');
      near(open.b.height, screen.cell, 0.6, 'it is exactly one terminal row high');
      near(open.bottom, promptBottom, 0.5, 'its bottom edge is where the handle\'s was');
      assert.ok(onRow(screen, open.b.top) < 0.6 && onRow(screen, open.b.bottom) < 0.6, 'it covers a whole row');
      assert.equal(await focusOf(page), 'field', 'the line takes the focus when it opens');
      const same = await rect(page, handle);
      for (const side of ['left', 'top', 'width', 'height']) near(same[side], folded[side], 0.5, `the handle is the same ${side} folded and open`);
      assert.equal(await show.getAttribute('aria-label'), 'Collapse the input box');
      const parts = await page.evaluate(() => {
        const form = document.getElementById('h5-translate');
        const input = document.getElementById('h5-translate-input');
        const seen = [...document.querySelectorAll('#h5-bottom button, #h5-bottom label')].filter(node => { const b = node.getBoundingClientRect(); return b.width > 2 && b.height > 2 && getComputedStyle(node).visibility !== 'hidden'; }).map(node => node.id);
        const style = getComputedStyle(form);
        const text = getComputedStyle(input);
        return { seen, background: style.backgroundColor, radius: style.borderTopLeftRadius, shadow: style.boxShadow, border: style.borderTopWidth, prompt: getComputedStyle(form, '::before').content, form: form.getBoundingClientRect().left,
          textLeft: input.getBoundingClientRect().left, font: `${text.fontSize} ${text.fontFamily}`, line: text.lineHeight, term: `${window.terms.at(-1).options.fontSize}px ${window.terms.at(-1).options.fontFamily}`,
          placeholder: input.placeholder, fieldset: getComputedStyle(input.parentElement.querySelector('fieldset')).display };
      });
      assert.deepEqual(parts.seen, [handle.slice(1), 'h5-line-mic'], 'no button in the line but the handle and the mic');
      assert.equal(parts.background, 'rgb(18, 18, 18)', 'the terminal\'s own background, opaque');
      assert.deepEqual([parts.radius, parts.shadow, parts.border, parts.fieldset], ['0px', 'none', '0px', 'none'], 'no frame and no ring');
      assert.equal(parts.font, parts.term, 'the terminal\'s font and size');
      near(parseFloat(parts.line), screen.cell, 0.6, 'one row per line');
      assert.match(parts.prompt, /❯/);
      near(parts.form, screen.left, 1, 'the prompt is at the terminal\'s first text column');
      assert.equal(parts.placeholder, 'Chinese → English, then send');
      // The text starts in the terminal's third column, as the XX of the drawn prompt does.
      const column = await page.evaluate(() => { const span = [...document.querySelectorAll('.h5-xterm:not([hidden]) .xterm-rows span')].find(node => node.textContent.startsWith('XX')); return span ? span.getBoundingClientRect().left : null; });
      assert.ok(column !== null, 'the drawn prompt has its placeholder text');
      near(parts.textLeft, column, 1, 'the same left text column as the terminal\'s prompt');
      await shot(page, 'open-empty');
      assert.equal((await resizesOf(page)).length, before, 'opening sends no resize');

      // Typing and sending: translate, then Enter; the line stays open with the focus in it.
      await page.keyboard.type('hello box');
      await shot(page, 'typing');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => window.sockets.at(-1).sent.some(item => item.includes('Translated text')));
      await page.waitForFunction(() => window.sockets.at(-1).sent.includes('\r'));
      assert.deepEqual(server.translations, ['hello box']);
      await inputIs(page, '');
      assert.equal(await focusOf(page), 'field', 'after a send the focus stays in the field');
      assert.equal((await place(page)).mode, 'open');
      await page.keyboard.type('as typed');
      await page.keyboard.press('Alt+Enter');
      await page.waitForFunction(() => window.sockets.at(-1).sent.some(item => item.includes('as typed')));
      assert.equal(await focusOf(page), 'field');

      // A draft of several lines grows UPWARD, one row per line, the bottom edge fixed.
      const one = await place(page);
      await page.keyboard.type('line one');
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('line two');
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('line three');
      await page.waitForTimeout(100);
      const three = await place(page);
      near(three.b.height, 3 * screen.cell, 1.5, 'three lines are three rows');
      near(three.b.bottom, one.b.bottom, 0.5, 'the bottom edge does not move');
      const low = await rect(page, handle);
      near(low.top, folded.top, 0.5, 'the handle stays beside the bottom row');
      await shot(page, 'three-lines');
      for (let i = 0; i < 60; i++) await page.keyboard.press('Shift+Enter');
      await page.waitForTimeout(150);
      const capped = await place(page);
      assert.ok(capped.b.height <= 360.5 && capped.b.height > 300, `it stops at half of the page's height (${capped.b.height})`);
      near(capped.b.bottom, one.b.bottom, 0.5, 'the bottom edge stays at the cap');
      await page.evaluate(() => { const input = document.getElementById('h5-translate-input'); input.value = 'line one\nline two\nline three'; input.dispatchEvent(new Event('input', { bubbles: true })); });
      assert.equal((await resizesOf(page)).length, before, 'typing and growing send no resize');

      // Esc folds it, the focus goes to the terminal, the draft is kept (a dot on the handle).
      await page.keyboard.press('Escape');
      await modeIs(page, 'collapsed');
      await settle(page);
      assert.equal(await focusOf(page), 'terminal', 'after a fold the focus goes to the terminal');
      assert.equal(await page.inputValue('#h5-translate-input'), 'line one\nline two\nline three', 'the draft survives the fold');
      assert.equal(await page.locator('.h5-ib-dot').count(), 1, 'a dot on the handle shows the kept draft');
      near((await rect(page, '.h5-ib-dot')).width, 6, 0.5, 'a 6px dot');
      assert.equal(await show.getAttribute('title'), 'Show the input box (draft kept) (Ctrl+;)\nRight-click the line for tools');
      await shot(page, 'folded-draft');

      // The handle opens it again; Esc with the focus in the TERMINAL does not fold it; the handle folds it.
      await show.click();
      await modeIs(page, 'open');
      await settle(page);
      await page.evaluate(() => document.querySelector('.h5-xterm:not([hidden]) textarea').focus());
      const escapes = (await sentOf(page)).filter(item => item === '\x1b').length;
      await page.keyboard.press('Escape');
      await page.waitForFunction(count => window.sockets.at(-1).sent.filter(item => item === '\x1b').length === count + 1, escapes);
      assert.equal((await place(page)).mode, 'open', 'Esc in the terminal is the terminal\'s');
      await show.click();
      await modeIs(page, 'collapsed');
      await settle(page);
      assert.equal(await focusOf(page), 'terminal', 'the handle gives the focus to the terminal');

      // Ctrl+; from the terminal opens it and focuses the field; the terminal gets nothing.
      const typedBefore = (await sentOf(page)).length;
      await page.keyboard.press('Control+;');
      await modeIs(page, 'open');
      await settle(page);
      assert.equal(await focusOf(page), 'field');
      assert.equal((await sentOf(page)).length, typedBefore);
      assert.equal((await resizesOf(page)).length, before, 'no resize through all of this');
      await context.close();
    }

    // ── One row at any font size, on the terminal's grid ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server);
      await claudeOn(page);
      await modeIs(page, 'collapsed');
      await page.locator(handle).click();
      await modeIs(page, 'open');
      await settle(page);
      const before = (await resizesOf(page)).length;
      for (const size of [9, 22, 13]) {
        await page.evaluate(value => { window.terms.at(-1).options.fontSize = value; }, size);
        await page.waitForFunction(value => {
          const screen = document.querySelector('.h5-xterm:not([hidden]) .xterm-screen').getBoundingClientRect();
          const cell = screen.height / window.terms.at(-1).rows;
          const bar = document.getElementById('h5-bottom').getBoundingClientRect();
          const k = (bar.bottom - screen.top) / cell;
          return getComputedStyle(document.getElementById('h5-translate-input')).fontSize === `${value}px` && Math.abs(bar.height - cell) < 0.8 && Math.abs(k - Math.round(k)) * cell < 0.6;
        }, size, { timeout: 4000 });
        const low = await rect(page, handle);
        near(low.height, Math.max(16, (await screenOf(page)).cell), 0.8, `font ${size}px: the handle`);
      }
      assert.equal((await resizesOf(page)).length, before, 'the line sends no resize of its own');
      await context.close();
    }

    // ── The line follows Claude's prompt row: the footer grows and shrinks, scrolled back it stays, a hand drag turns it off, the menu turns it on again ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { storage: CLEAR });
      await page.setViewportSize({ width: 1440, height: 900 });
      await claudeOn(page);
      await modeIs(page, 'collapsed');
      await page.waitForTimeout(300);
      const scroll = Array.from({ length: 80 }, (_, i) => `output ${i}`).join('\r\n');
      await page.evaluate(text => new Promise(done => window.terms.at(-1).write(`${text}\r\n`, done)), scroll);
      const none = await drawFooter(page, 0);
      await onPrompt(page, none); // folded: the handle is on the prompt row
      await page.locator(handle).click();
      await modeIs(page, 'open');
      await settle(page);
      await onPrompt(page, none);
      const resizes = (await resizesOf(page)).length;
      await shot(page, 'follow-0-agents');
      const low = await place(page);
      const screen = await screenOf(page);
      // Six agents: the prompt row goes up by eight rows, the line with it, with no animation and no transition.
      const six = await drawFooter(page, 6);
      await onPrompt(page, six);
      near((await place(page)).bottom - low.bottom, (six - none) * screen.cell, 0.8, 'moved up by the rows the footer grew');
      // The bar itself has no animation and no transition of its place (MUI's Paper only transitions its shadow; the handle's ripple is the click's).
      assert.deepEqual(await page.evaluate(() => { const bar = document.getElementById('h5-bottom'); return [document.getAnimations().filter(a => a.effect?.target === bar).length, getComputedStyle(bar).transitionProperty]; }), [0, 'box-shadow'], 'a jump');
      await shot(page, 'follow-6-agents');
      const one = await drawFooter(page, 1);
      await onPrompt(page, one);
      // A draft of several lines grows upward from the prompt row.
      await page.fill('#h5-translate-input', 'one\ntwo\nthree');
      await onPrompt(page, one);
      near((await rect(page, '#h5-bottom')).height, 3 * screen.cell, 1.5, 'three rows');
      await page.fill('#h5-translate-input', '');
      // Scrolled back into the history: it stays where it was.
      const before = await place(page);
      await page.evaluate(() => window.terms.at(-1).scrollLines(-30));
      await page.waitForTimeout(200);
      near((await place(page)).bottom, before.bottom, 0.5, 'scrolled back, it stays');
      await page.evaluate(() => window.terms.at(-1).scrollToBottom());
      await onPrompt(page, one);
      // No footer (a dialog in place of the prompt): it stays.
      await page.evaluate(() => new Promise(done => window.terms.at(-1).write('\x1b[2J\x1b[HDo you want to proceed?\r\n\u276f 1. Yes\r\n  2. No', done)));
      await page.waitForTimeout(200);
      near((await place(page)).bottom, before.bottom, 0.5, 'no prompt row, it stays');
      await drawFooter(page, 0);
      await onPrompt(page, none);
      assert.equal(await following(page), null, 'following is the default');
      // A drag of the handle places it by hand and turns following off.
      await dragFrom(page, centre(await rect(page, handle)), -200);
      const placed = await place(page);
      near(placed.bottom, low.bottom + 200, screen.cell, 'dragged up');
      assert.equal(await following(page), 'off');
      assert.equal(await stored(page), String(Math.round(placed.bottom)));
      await drawFooter(page, 6);
      await page.waitForTimeout(200);
      near((await place(page)).bottom, placed.bottom, 0.5, 'it stays where it was placed');
      await openMenu(page);
      assert.equal(await followItem(page).getAttribute('aria-checked'), 'false');
      assert.equal(await followItem(page).textContent(), "Follow Claude's prompt row");
      await page.waitForTimeout(400);
      await shot(page, 'follow-menu-off');
      // Turned on again it jumps back at once.
      await followItem(page).click();
      await followItem(page).waitFor({ state: 'hidden' });
      await onPrompt(page, six);
      assert.equal(await following(page), null);
      await openMenu(page);
      assert.equal(await followItem(page).getAttribute('aria-checked'), 'true');
      await page.waitForTimeout(400);
      await shot(page, 'follow-menu-on');
      // And off from the menu: the hand-placed position applies again.
      await followItem(page).click();
      await page.waitForFunction(want => Math.abs(document.getElementById('h5-terminal').getBoundingClientRect().bottom - document.getElementById('h5-bottom').getBoundingClientRect().bottom - want) < 0.8, placed.bottom, { timeout: 4000 });
      assert.equal(await following(page), 'off');
      assert.equal((await resizesOf(page)).length, resizes, 'following never resizes the terminal');
      await context.close();
    }

    // ── Dragging: the block and the box's strip, vertical only, stored, kept over a reload, clamped in a shorter window ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server);
      await claudeOn(page);
      await handleShown(page);
      await modeIs(page, 'collapsed');
      const before = (await resizesOf(page)).length;
      const start = await place(page);
      const screen = await screenOf(page);
      // A press that moves under 4px is a click: the line opens.
      let at = centre(start.b);
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.mouse.move(at.x + 1, at.y + 3);
      await page.mouse.up();
      await modeIs(page, 'open');
      assert.equal(await stored(page), null, 'a click stores nothing');
      await page.keyboard.press('Escape');
      await modeIs(page, 'collapsed');
      await settle(page);
      // A drag of the handle: up 80px, sideways 60px: only the vertical part counts, and what is shown is on a row edge.
      at = centre((await place(page)).b);
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.mouse.move(at.x + 60, at.y - 40, { steps: 6 });
      assert.equal(await page.evaluate(() => document.getElementById('h5-bottom').hasAttribute('data-dragging')), true, 'a drag is on');
      await page.mouse.move(at.x + 60, at.y - 80, { steps: 6 });
      await page.mouse.up();
      let now = await place(page);
      near(now.bottom, start.bottom + 80, screen.cell, 'the handle moved up 80px');
      assert.ok(onRow(screen, now.b.bottom) < 0.6, 'snapped to the rows');
      near(now.b.left, start.a.left, 0.5, 'and not sideways');
      assert.equal(now.mode, 'collapsed', 'a drag does not open the line (the click that ends it is dropped)');
      assert.equal(await stored(page), String(Math.round(now.bottom)), 'the shown distance is stored as one integer');
      const kept = await stored(page);
      const rest = now.bottom;
      // Escape during a drag puts it back and stores nothing new.
      at = centre(now.b);
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.mouse.move(at.x, at.y + 100, { steps: 6 });
      near((await place(page)).bottom, rest - 100, screen.cell, 'it follows the pointer down');
      await page.keyboard.press('Escape');
      near((await place(page)).bottom, rest, 0.5, 'Escape puts it back');
      await page.mouse.up();
      assert.equal(await stored(page), kept);
      assert.equal((await place(page)).mode, 'collapsed', 'Escape during a drag folds nothing');
      // Open it: the line is at the same place; drag it by the handle: down 50px.
      await page.locator(handle).click();
      await modeIs(page, 'open');
      await settle(page);
      near((await place(page)).bottom, rest, 0.5, 'the open line has the same bottom edge');
      await dragFrom(page, centre(await rect(page, handle)), 50);
      now = await place(page);
      near(now.bottom, rest - 50, screen.cell, 'the handle moved the line down 50px');
      assert.ok(onRow(screen, now.b.top) < 0.6, 'still on whole rows');
      assert.equal(now.mode, 'open', 'dragging the handle does not fold the line');
      near(now.b.right, now.a.right, 0.5, 'still to the right edge');
      // Dragging past the top stops at the top of the area; past the bottom at 0.
      await dragFrom(page, centre(await rect(page, handle)), -900, { steps: 12 });
      now = await place(page);
      near(now.b.top, now.a.top, screen.cell, 'the top of the line stops at the top of the terminal area');
      await dragFrom(page, centre(await rect(page, handle)), 900, { steps: 12 });
      now = await place(page);
      assert.ok(now.bottom >= 0 && now.bottom < screen.cell, `the bottom edge stops at the lowest row of the area (${now.bottom})`);
      await dragFrom(page, centre(await rect(page, handle)), -150);
      near((await place(page)).bottom, 150, screen.cell);
      await page.keyboard.press('Escape');
      await modeIs(page, 'collapsed');
      await settle(page);
      assert.equal((await resizesOf(page)).length, before, 'dragging, opening and folding never resized the terminal');
      // A shorter window: only what is SHOWN is clamped; the stored value stays and comes back when the window grows.
      await dragFrom(page, centre((await place(page)).b), -250);
      const high = await stored(page);
      assert.ok(Number(high) > 370, `stored high up (${high})`);
      await page.setViewportSize({ width: 1280, height: 420 });
      await page.waitForTimeout(300);
      now = await place(page);
      assert.ok(now.bottom < Number(high) && now.b.top >= now.a.top - 0.5, `shown clamped inside the shorter area (${now.bottom})`);
      assert.equal(await stored(page), high, 'the stored value stays');
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.waitForTimeout(300);
      near((await place(page)).bottom, Number(high), screen.cell, 'the stored distance comes back when the window grows again');
      // The distance survives a reload.
      await page.evaluate(key => localStorage.setItem(key, '222'), PLACE);
      await reload(page);
      await claudeOn(page);
      await page.waitForTimeout(200);
      near((await place(page)).bottom, 222, screen.cell, 'the stored distance is used after a reload');
      assert.ok(onRow(await screenOf(page), (await place(page)).b.bottom) < 0.6, 'snapped after a reload');
      await context.close();
      // A bad stored value gives the default.
      for (const bad of ['abc', '-5', '12.5', '']) {
        const second = await openPage(browser, server, { storage: { [PLACE]: bad } });
        await claudeOn(second.page);
        near((await place(second.page)).bottom, 96, 16, `a stored "${bad}" gives 96`);
        await second.context.close();
      }
    }

    // ── The mouse handle: on the right at the same height the line leaves 56px; on the left edge the block stays 8px clear ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server);
      await claudeOn(page);
      await handleShown(page);
      const mouse = await rect(page, '#h5-mouse-handle');
      await page.locator(handle).click();
      await modeIs(page, 'open');
      await settle(page);
      let now = await place(page);
      // The default place is a row of the grid: whether it reaches the handle depends on where the rows lie.
      const overlaps = now.b.bottom > mouse.top && now.b.top < mouse.bottom;
      near(now.b.right, now.a.right - (overlaps ? 56 : 0), 0.5, 'at the default place the line leaves the 56px only where it overlaps the handle vertically');
      const target = now.a.bottom - (mouse.top + mouse.height / 2) - now.b.height / 2;
      await dragFrom(page, centre(await rect(page, handle)), now.bottom - target);
      now = await place(page);
      near(now.a.right - now.b.right, 56, 0.5, 'a line at the handle\'s height leaves 56px on its right, so the mic is never under it');
      const mic = await rect(page, '#h5-line-mic');
      const h2 = await rect(page, '#h5-mouse-handle');
      assert.ok(mic.right <= h2.left - 11, 'the mic is left of the handle');
      await dragFrom(page, centre(await rect(page, handle)), -120);
      now = await place(page);
      near(now.a.right - now.b.right, 0, 0.5, 'at another height there is no inset');
      await context.close();

      const left = await openPage(browser, server, { storage: { 'h5-mouse-handle': JSON.stringify({ x: 0, y: 0.8 }) } });
      await claudeOn(left.page);
      await handleShown(left.page);
      await modeIs(left.page, 'collapsed');
      const hb = await rect(left.page, '#h5-mouse-handle');
      assert.ok(hb.left - (await area(left.page)).left < 5, `the handle is on the left edge of the terminal area (${hb.left})`);
      const clear = async label => {
        const p = await place(left.page);
        const h = await rect(left.page, '#h5-mouse-handle');
        assert.ok(p.b.bottom <= h.top - 8 + 0.5 || p.b.top >= h.bottom + 8 - 0.5, `${label}: 8px clear of the handle (${JSON.stringify({ block: [p.b.top, p.b.bottom], handle: [h.top, h.bottom] })})`);
      };
      await clear('placed');
      const inHandle = Math.round((await area(left.page)).bottom - (hb.top + hb.height / 2) - 8);
      await left.page.evaluate(([key, value]) => localStorage.setItem(key, value), [PLACE, String(inHandle)]);
      await reload(left.page);
      await claudeOn(left.page);
      await handleShown(left.page);
      await clear('a stored place on the handle');
      assert.equal(await stored(left.page), String(inHandle), 'the stored value is not changed by it');
      for (const dy of [-60, 60]) {
        const h = await rect(left.page, '#h5-mouse-handle');
        const startY = dy < 0 ? h.bottom + 100 : h.top - 100;
        const wanted = Math.round((await area(left.page)).bottom - (startY + 8));
        await left.page.evaluate(([key, value]) => localStorage.setItem(key, value), [PLACE, String(wanted)]);
        await reload(left.page);
        await claudeOn(left.page);
        await handleShown(left.page);
        const from = centre((await place(left.page)).b);
        await left.page.mouse.move(from.x, from.y);
        await left.page.mouse.down();
        for (let i = 1; i <= 12; i += 1) {
          await left.page.mouse.move(from.x, from.y + (dy * 3 * i) / 12);
          await clear(`dragging (${dy})`);
        }
        await left.page.mouse.up();
      }
      await left.context.close();
    }

    // ── Claude's question folds an open box and shows no bottom bar; it opens again when the question is over ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server);
      await claudeOn(page);
      await page.locator(handle).click();
      await modeIs(page, 'open');
      await settle(page);
      await page.keyboard.type('keep me');
      server.question = 'select';
      await page.evaluate(() => { const visibility = value => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value }); document.dispatchEvent(new Event('visibilitychange')); }; visibility('hidden'); visibility('visible'); });
      await page.waitForFunction(() => { const state = window.H5UI.get(); const t = state.shownTarget; return Boolean(t && state.terminalActivity && state.terminalActivity[t.sourceKey] && state.terminalActivity[t.sourceKey][t.taskId] && state.terminalActivity[t.sourceKey][t.taskId][t.terminalId] === 'select'); }, null, { timeout: 5000 });
      await modeIs(page, 'collapsed');
      await settle(page);
      assert.equal(await focusOf(page), 'terminal', 'the answer is typed in the terminal');
      const q = await place(page);
      near(q.b.width, 20, 0.5, 'the handle stays at the edge, no bottom bar');
      near(q.a.bottom, (await rect(page, '#h5-app')).bottom, 0.5, 'and the terminal keeps the full height');
      assert.equal(await page.inputValue('#h5-translate-input'), 'keep me', 'the draft is kept');
      server.question = null;
      await page.evaluate(() => { const visibility = value => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value }); document.dispatchEvent(new Event('visibilitychange')); }; visibility('hidden'); visibility('visible'); });
      await page.waitForFunction(() => { const state = window.H5UI.get(); const t = state.shownTarget; const now = t && state.terminalActivity && state.terminalActivity[t.sourceKey] && state.terminalActivity[t.sourceKey][t.taskId]; return !(now && now[t.terminalId] === 'select'); }, null, { timeout: 5000 });
      await modeIs(page, 'open');
      await settle(page);
      assert.equal(await focusOf(page), 'field', 'the question is over: it opens again, the focus in it');
      await context.close();
    }

    // ── The browser request card of the session shown (Terminal.jsx `SessionRequest`) stays fully visible and usable beside the block and the box ──
    // Collapsed, open at one line, open with a three-line draft, a card shown while the box grows, and the box dragged up: the card is inside the terminal area, no part of it
    // is under the block or the box, no control of the bar is under it (a point in the middle of each button hits that button) and a real click on "Allow once" posts its answer.
    {
      const server = { translations: [], question: null, answers: [] };
      const { context, page } = await openPage(browser, server, { requests: true });
      const card = cardKit(page, server);
      await claudeOn(page);
      // Collapsed: the card keeps 8px from the bottom and 32px from the left edge (the block is 20px wide).
      const collapsed = await card.check('collapsed', 8);
      assert.equal(collapsed.mode, 'collapsed');
      near(collapsed.card.left - collapsed.area.left, Math.max(32, (collapsed.area.right - collapsed.area.left - 560) / 2 + 12), 20, 'collapsed: the card keeps clear of the block on the left');
      // Open at one line: the line is full width; the card sits above it.
      await page.locator(handle).click();
      await modeIs(page, 'open');
      await settle(page);
      const open = await card.check('open');
      assert.ok(open.card.bottom <= open.bar.top + 0.5, 'open: the card is above the box');
      // Open with three lines: the box grows upward and the card is above its new top (an answer to a request moves the focus to the terminal: back into the field first).
      await page.locator('#h5-translate-input').click();
      await page.keyboard.type('line one');
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('line two');
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('line three');
      await page.waitForTimeout(150);
      const three = await card.check('three lines');
      assert.ok(three.bar.top < open.bar.top - 20, 'the box did grow');
      assert.ok(three.card.bottom <= three.bar.top + 0.5, 'three lines: the card is above the grown box');
      // A card that is already shown follows a box that grows under it.
      await card.push([card.request()]);
      await page.locator('#h5-session-request .h5-browser-request').waitFor({ timeout: 8000 });
      await page.locator('#h5-translate-input').click();
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('line four');
      await page.waitForTimeout(250);
      const grown = await page.evaluate(() => ({ cardBottom: document.getElementById('h5-session-request').getBoundingClientRect().bottom, barTop: document.getElementById('h5-bottom').getBoundingClientRect().top }));
      assert.ok(grown.cardBottom <= grown.barTop + 0.5, `a card already shown follows the growing box (${JSON.stringify(grown)})`);
      await card.push([]);
      await page.locator('#h5-session-request').waitFor({ state: 'detached', timeout: 5000 });
      // Folded again: the card is back at the bottom.
      await page.keyboard.press('Escape');
      await modeIs(page, 'collapsed');
      await settle(page);
      await card.check('collapsed again', 8);
      await context.close();
      // The box 400px from the bottom: the card has room under it and stays at the bottom, where it was.
      const highServer = { translations: [], question: null, answers: [] };
      const high = await openPage(browser, highServer, { requests: true, storage: { [PLACE]: '400' } });
      await claudeOn(high.page);
      await high.page.locator(handle).click();
      await modeIs(high.page, 'open');
      await settle(high.page);
      const under = await cardKit(high.page, highServer).check('open and high', 8);
      assert.ok(under.card.top >= under.bar.bottom + 0.5, 'open and high: the card is under the box');
      await high.context.close();
      // A window too short for the card and the box: the card is on top, inside the area, its buttons work (the box's own controls are then partly under it).
      const shortServer = { translations: [], question: null, answers: [] };
      const short = await openPage(browser, shortServer, { requests: true, viewport: { width: 1280, height: 290 } });
      await claudeOn(short.page);
      await short.page.locator(handle).click();
      await modeIs(short.page, 'open');
      await settle(short.page);
      const tight = await cardKit(short.page, shortServer).check('short window', null, { overlap: true });
      assert.equal(tight.over, '4', 'a short window: the card is the layer on top');
      await short.context.close();
    }

    // ── The right click: the tools that had buttons, each doing what the button does ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { storage: CLEAR });
      await claudeOn(page);
      await page.locator(handle).click();
      await modeIs(page, 'open');
      await settle(page);
      await ontoPrompt(page);
      await openMenu(page);
      assert.equal(await page.locator('#h5-line-follow').getAttribute('aria-checked'), 'true', 'the line menu says it follows the prompt row');
      const rows = await page.locator('#h5-more-menu [role="menuitem"]:visible').evaluateAll(items => items.map(node => [node.id, node.textContent]));
      assert.deepEqual(rows, [['h5-line-image', 'Upload image or file'], ['h5-line-voice', 'Voice inputCtrl+\''], ['h5-line-commands', 'Saved commands'], ['h5-line-docs', 'Docs'],
        ['h5-line-recent', 'Recent sessions'], ['h5-translate-send', 'Send as typed, without translating'], ['h5-line-collapse', 'Collapse the input boxEsc']]);
      await page.waitForTimeout(350);
      await shot(page, 'menu');
      await page.keyboard.press('Escape');
      await page.locator('#h5-line-collapse').waitFor({ state: 'hidden' });
      assert.equal((await place(page)).mode, 'open', 'Escape in the menu closes the menu only');
      assert.equal(await page.evaluate(() => { const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); document.getElementById('h5-translate-input').dispatchEvent(event); return event.defaultPrevented; }), true, 'not the browser\'s own menu');
      await page.keyboard.press('Escape');
      await page.locator('#h5-line-collapse').waitFor({ state: 'hidden' });

      // Saved commands: the list opens above the line; a command keeps the line open with the focus in it.
      await openMenu(page);
      await page.locator('#h5-line-commands').click();
      await page.locator('.h5-add-menu').waitFor();
      const list = await rect(page, '.h5-add-menu');
      const band = await rect(page, '#h5-bottom');
      assert.ok(list.bottom <= band.top + 0.5 && list.left >= band.left - 0.5 && list.right <= band.right + 0.5 && list.top >= 0, `above the line (${JSON.stringify({ list, band })})`);
      await page.keyboard.press('Escape');
      await page.locator('.h5-add-menu').waitFor({ state: 'detached' });
      assert.equal((await place(page)).mode, 'open', 'the first Escape closes the list only');
      await openMenu(page);
      await page.locator('#h5-line-commands').click();
      await page.locator('.h5-add-menu-command', { hasText: '/compact' }).first().click();
      await page.waitForFunction(() => window.sockets.at(-1).sent.some(item => item.includes('/compact')));
      assert.equal(await focusOf(page), 'field');

      // Upload: the file picker; Docs and Recent sessions: the same actions as their buttons.
      await openMenu(page);
      const chooser = page.waitForEvent('filechooser', { timeout: 4000 }).catch(() => null);
      await page.evaluate(() => { window.picked = 0; document.getElementById('h5-image-picker').addEventListener('click', () => { window.picked += 1; }); });
      await page.locator('#h5-line-image').click();
      await page.waitForFunction(() => window.picked === 1);
      await chooser;
      await page.evaluate(() => { window.called = []; const actions = window.H5UI.actions || (window.H5UI.ui && window.H5UI.ui.actions); window.acts = actions; });
      await openMenu(page);
      await page.locator('#h5-line-recent').click();
      await page.locator('#h5-switcher').waitFor({ state: 'visible' });
      await page.keyboard.press('Escape');
      await page.locator('#h5-switcher').waitFor({ state: 'hidden' });
      await openMenu(page);
      await page.locator('#h5-line-docs').click();
      await page.waitForFunction(() => Boolean(window.H5UI.get().design && window.H5UI.get().design.open));
      await context.close();

      // Send as typed, and Collapse.
      const again = await openPage(browser, server);
      await claudeOn(again.page);
      await again.page.locator(handle).click();
      await modeIs(again.page, 'open');
      await settle(again.page);
      await again.page.keyboard.type('raw text');
      await openMenu(again.page);
      await again.page.locator('#h5-translate-send').click();
      await again.page.waitForFunction(() => window.sockets.at(-1).sent.some(item => item.includes('raw text')));
      await openMenu(again.page);
      await again.page.locator('#h5-line-collapse').click();
      await modeIs(again.page, 'collapsed');
      await again.context.close();
    }

    // ── Voice: hold the mic and release to send, release far from it, a short click, Ctrl+', the menu, a blocked microphone ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { storage: CLEAR });
      await claudeOn(page);
      await page.locator(handle).click();
      await modeIs(page, 'open');
      await settle(page);
      await ontoPrompt(page);
      const before = (await resizesOf(page)).length;
      const mic = await rect(page, '#h5-line-mic');
      const line = await rect(page, '#h5-translate');
      assert.ok(mic.top >= line.top - 0.5 && mic.bottom <= line.bottom + 0.5 && line.right - mic.right < 8, 'the mic is at the right end, inside the row');
      assert.equal(await page.locator('#h5-line-mic').getAttribute('title'), 'Hold to speak, release to send');
      const holdMic = async () => {
        const at = centre(await rect(page, '#h5-line-mic'));
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        await page.waitForFunction(() => /^Listening 0:0\d · release to send$/.test(document.querySelector('.h5-ib-caption')?.textContent || ''), null, { timeout: 8000 });
        await page.waitForTimeout(500);
        return at;
      };
      const said = text => page.evaluate(words => window.speech.at(-1).emit(JSON.stringify({ header: { event: 'result-generated' }, payload: { output: { sentence: { text: words, sentence_id: 1, sentence_end: false } } } })), text);

      // Held: recording; released on the icon: waits for the last words, then translates and sends with what was typed.
      await page.keyboard.type('typed ');
      await holdMic();
      await said('and spoken');
      await inputIs(page, 'typed and spoken');
      assert.equal(await page.locator('#h5-line-mic').getAttribute('data-state'), 'on');
      assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('h5-line-mic'), '::before').backgroundColor), 'rgb(244, 67, 54)', 'a solid disc in the error colour');
      assert.equal(await page.locator('.vi-wave:visible').count(), 0, 'no floating wave over the hidden button');
      const text = await rect(page, '#h5-translate-input');
      const words = await rect(page, '.h5-ib-caption');
      assert.ok(text.right <= words.left + 0.5, 'the draft never runs under the caption');
      await shot(page, 'listening');
      await page.evaluate(() => { window.lastWords = 'and spoken words'; });
      await page.mouse.up();
      await page.waitForFunction(() => window.sockets.at(-1).sent.some(item => item.includes('Translated text')), null, { timeout: 8000 });
      assert.deepEqual(server.translations, ['typed and spoken words'], 'the words still being recognised are not lost');
      await inputIs(page, '');

      // Released far from the icon: recording stops, nothing is sent, the text stays.
      await page.evaluate(() => { window.lastWords = 'kept words'; });
      const at = await holdMic();
      await page.mouse.move(at.x - 120, at.y, { steps: 4 });
      await page.mouse.up();
      await inputIs(page, 'kept words');
      await page.waitForFunction(() => !document.querySelector('.h5-ib-caption'));
      assert.equal(server.translations.length, 1, 'nothing was sent');

      // Escape while holding does the same.
      await page.evaluate(() => { document.getElementById('h5-translate-input').value = ''; window.lastWords = 'escaped'; });
      await holdMic();
      await page.keyboard.press('Escape');
      await page.mouse.up();
      await inputIs(page, 'escaped');
      assert.equal(server.translations.length, 1);
      assert.equal((await place(page)).mode, 'open', 'and the line stays open');

      // A short click records and sends nothing.
      await page.evaluate(() => { document.getElementById('h5-translate-input').value = 'still here'; window.lastWords = 'never'; });
      await page.locator('#h5-line-mic').click({ delay: 60 });
      await page.waitForTimeout(500);
      assert.equal(await page.inputValue('#h5-translate-input'), 'still here');
      assert.equal(server.translations.length, 1);
      assert.equal(await caption(page), '');

      // Ctrl+' from the folded line: opens it and listens; Esc stops only; the next Esc folds.
      await page.evaluate(() => { const input = document.getElementById('h5-translate-input'); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.keyboard.press('Escape');
      await modeIs(page, 'collapsed');
      await settle(page);
      await page.evaluate(() => { window.lastWords = 'free speech'; });
      const typed = (await sentOf(page)).length;
      await page.keyboard.press('Control+\'');
      await modeIs(page, 'open');
      await page.waitForFunction(() => /^Listening 0:0\d · Esc to stop$/.test(document.querySelector('.h5-ib-caption')?.textContent || ''), null, { timeout: 8000 });
      assert.equal(await focusOf(page), 'field');
      assert.equal((await sentOf(page)).length, typed, 'the terminal got nothing from the shortcut');
      await page.keyboard.press('Escape');
      await inputIs(page, 'free speech');
      assert.equal((await place(page)).mode, 'open', 'the first Escape stops listening only');
      await page.keyboard.press('Escape');
      await modeIs(page, 'collapsed');
      await settle(page);

      // Ctrl+' again stops; Enter while listening waits for the finish and sends.
      await page.keyboard.press('Control+;');
      await modeIs(page, 'open');
      await settle(page);
      await page.evaluate(() => { const input = document.getElementById('h5-translate-input'); input.value = ''; window.lastWords = 'stopped by key'; });
      await page.keyboard.press('Control+\'');
      await page.waitForFunction(() => document.querySelector('.h5-ib-caption')?.textContent.startsWith('Listening'), null, { timeout: 8000 });
      await page.waitForTimeout(300);
      await page.keyboard.press('Control+\'');
      await inputIs(page, 'stopped by key');
      assert.equal(server.translations.length, 1, 'stopping sends nothing');
      await page.evaluate(() => { const input = document.getElementById('h5-translate-input'); input.value = ''; window.lastWords = 'sent by enter'; });
      await openMenu(page);
      await page.locator('#h5-line-voice').click();
      await page.waitForFunction(() => document.querySelector('.h5-ib-caption')?.textContent.startsWith('Listening'), null, { timeout: 8000 });
      await page.waitForTimeout(300);
      await openMenu(page);
      assert.match(await page.locator('#h5-line-voice').innerText(), /Stop voice input/);
      await page.keyboard.press('Escape');
      await page.locator('#h5-line-collapse').waitFor({ state: 'hidden' });
      await page.locator('#h5-translate-input').focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => window.sockets.at(-1).sent.filter(item => item.includes('Translated text')).length >= 2, null, { timeout: 8000 });
      assert.deepEqual(server.translations.slice(1), ['sent by enter']);

      // A blocked microphone: told in the line, gone at the next key.
      // (The microphone kept ready from the recording before is let go first, or no new one would be asked for.)
      await page.evaluate(() => { window.VoiceInput.setStayReady(false); window.denyMic = true; });
      await page.locator('#h5-line-mic').click({ delay: 400 });
      await page.waitForFunction(() => document.querySelector('.h5-ib-caption[data-kind="error"]'), null, { timeout: 5000 });
      assert.equal(await caption(page), 'Microphone blocked. Allow it in the browser\'s site settings.');
      assert.equal(await page.locator('#h5-line-mic').getAttribute('data-state'), 'off');
      await shot(page, 'blocked');
      await page.locator('#h5-translate-input').focus();
      await page.keyboard.press('a');
      await page.waitForFunction(() => !document.querySelector('.h5-ib-caption'));
      assert.equal((await resizesOf(page)).length, before, 'voice sends no resize');
      await context.close();
    }

    // ── Voice with Tencent Cloud as the engine: hold and release sends what the service says last; a refusal is told ──
    {
      const server = { translations: [], question: null, tencent: true };
      const { context, page } = await openPage(browser, server, { storage: CLEAR });
      await claudeOn(page);
      await page.locator(handle).click();
      await modeIs(page, 'open');
      await settle(page);
      await page.evaluate(() => { window.lastWords = 'from tencent'; });
      const at = centre(await rect(page, '#h5-line-mic'));
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.waitForFunction(() => /release to send$/.test(document.querySelector('.h5-ib-caption')?.textContent || ''), null, { timeout: 8000 });
      await page.waitForTimeout(500);
      await page.evaluate(() => window.speech.at(-1).emit(JSON.stringify({ code: 0, result: { voice_text_str: 'from', slice_type: 1, index: 0 } })));
      await inputIs(page, 'from');
      await page.mouse.up();
      await page.waitForFunction(() => window.sockets.at(-1).sent.some(item => item.includes('Translated text')), null, { timeout: 8000 });
      assert.deepEqual(server.translations, ['from tencent'], 'the last result is waited for and sent');
      assert.equal(await page.evaluate(() => window.speech.at(-1).url), 'wss://asr.cloud.tencent.com/asr/v2/1250000000?signature=s', 'the signed address as it is');
      const frames = await page.evaluate(() => window.speech.at(-1).sent);
      assert.ok(frames.length > 2 && frames.at(-1) === '{"type":"end"}', 'audio frames, then the end');
      await page.evaluate(() => { window.tencentCode = 4003; });
      await page.locator('#h5-line-mic').click({ delay: 500 });
      // Told as a notice of the page, like every other error of the service.
      await page.getByText('Speech recognition is not enabled for this Tencent Cloud account', { exact: false }).first().waitFor({ timeout: 8000 });
      assert.equal(await page.locator('#h5-line-mic').getAttribute('data-state'), 'idle');
      await context.close();
    }

    // ── The choice bubbles of the held mic: which there are, the default, one outcome each, far, gone, a session change ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { storage: CLEAR });
      await claudeOn(page);
      await page.locator(handle).click();
      await modeIs(page, 'open');
      await settle(page);
      await ontoPrompt(page);
      const config = review => ({ enabled: true, hasApiKey: true, review_before_send: review });
      const bubbles = () => page.evaluate(() => [...document.querySelectorAll('[data-voice-bubble]')].map(node => `${node.dataset.voiceBubble}${node.hasAttribute('data-default') ? '*' : ''}${node.hasAttribute('data-chosen') ? '!' : ''}`));
      const gone = () => page.locator('.h5-voice-bubbles').waitFor({ state: 'detached', timeout: 5000 });
      const terminalSent = async () => (await page.evaluate(() => window.sockets.flatMap(socket => socket.sent))).filter(item => !item.startsWith('{')).join('|');
      const reset = () => page.evaluate(() => {
        const input = document.getElementById('h5-translate-input');
        input.value = '';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        for (const socket of window.sockets) socket.sent.length = 0;
      });
      // Holds the mic with `words` to be recognised, waits for the bubbles.
      const hold = async words => {
        await reset();
        server.translations.length = 0;
        await page.evaluate(value => { window.lastWords = value; }, words);
        const at = centre(await rect(page, '#h5-line-mic'));
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        await page.locator('[data-voice-bubble]').first().waitFor({ timeout: 8000 });
        await page.waitForTimeout(400);
        return at;
      };
      const slide = async id => {
        const to = centre(await rect(page, `[data-voice-bubble="${id}"]`));
        await page.mouse.move(to.x, to.y, { steps: 5 });
        await page.locator(`[data-voice-bubble="${id}"][data-chosen]`).waitFor({ timeout: 3000 });
      };
      const sent = () => page.waitForFunction(() => window.sockets.at(-1).sent.includes('\r'), null, { timeout: 8000 });
      const quiet = async label => {
        await page.waitForTimeout(500);
        assert.equal(await terminalSent(), '', `${label}: nothing went to the terminal`);
      };

      // Four bubbles, the default marked by the setting, inside the terminal area, above the line at the mic.
      server.config = config(false);
      const at = await hold('plain words');
      assert.deepEqual(await bubbles(), ['translate-box', 'translate-send*', 'spoken-box', 'spoken-send']);
      const [group, mic, line, a] = [await rect(page, '.h5-voice-bubbles'), await rect(page, '#h5-line-mic'), await rect(page, '#h5-bottom'), await area(page)];
      await settle(page);
      await page.waitForFunction(() => document.getAnimations().every(animation => !animation.id.startsWith('h5-motion:voice')));
      const still = await rect(page, '.h5-voice-bubbles');
      near(still.right, mic.right, 1, 'right edges on each other');
      assert.ok(still.bottom <= line.top - 4 && still.left >= a.left && still.top >= a.top && still.right <= a.right, `above the line, inside the area ${JSON.stringify({ group, still, line, a })}`);
      near((await rect(page, '[data-voice-bubble="translate-box"]')).height, 28, 0.5, '28px with a pointer');
      assert.match(await caption(page), /^Listening 0:0\d · release to send$/);
      await shot(page, 'bubbles');
      await slide('spoken-box');
      assert.equal(await caption(page), 'Release: as spoken, into the box');
      await shot(page, 'bubbles-chosen');
      await page.mouse.move(at.x, at.y, { steps: 5 });
      await page.waitForFunction(() => !document.querySelector('[data-chosen]'));
      // A plain release with "Review before sending" off: translate and send.
      await page.mouse.up();
      await sent();
      assert.deepEqual(server.translations, ['plain words']);
      assert.match(await terminalSent(), /Translated text/);
      await gone();

      // The four in touch sizes, for the screenshot (see the two-bubble case below).
      await page.evaluate(() => { document.documentElement.dataset.input = 'touch'; });
      await hold('for a finger');
      near((await rect(page, '[data-voice-bubble="spoken-box"]')).height, 44, 0.5, '44px for a finger');
      await shot(page, 'bubbles-touch');
      await slide('spoken-box');
      await shot(page, 'bubbles-touch-chosen');
      await page.keyboard.press('Escape');
      await page.mouse.up();
      await gone();
      await page.evaluate(() => { document.documentElement.dataset.input = 'pointer'; });

      // Review on: the default is "into the box", and a plain release does that.
      server.config = config(true);
      await hold('review words');
      assert.deepEqual(await bubbles(), ['translate-box*', 'translate-send', 'spoken-box', 'spoken-send']);
      assert.match(await caption(page), /release to translate into the box$/);
      await page.mouse.up();
      await inputIs(page, 'Translated text');
      await quiet('review default');
      await gone();

      // Translate and send, whatever the setting.
      await hold('send these');
      await slide('translate-send');
      assert.equal(await caption(page), 'Release: translate and send');
      await page.mouse.up();
      await sent();
      assert.deepEqual(server.translations, ['send these']);
      assert.match(await terminalSent(), /Translated text/);
      await inputIs(page, '');
      await gone();

      // Translate into the box, whatever the setting; Enter then sends it as it is.
      server.config = config(false);
      await hold('box these');
      await slide('translate-box');
      assert.equal(await caption(page), 'Release: translate, into the box');
      await page.mouse.up();
      await inputIs(page, 'Translated text');
      await quiet('translate into the box');
      assert.deepEqual(server.translations, ['box these']);
      assert.equal(await focusOf(page), 'field');
      await page.keyboard.press('Enter');
      await sent();
      assert.deepEqual(server.translations, ['box these'], 'the reviewed translation is not translated again');

      // As spoken, into the box.
      await hold('keep spoken');
      await slide('spoken-box');
      await page.mouse.up();
      await inputIs(page, 'keep spoken');
      await quiet('as spoken into the box');
      assert.deepEqual(server.translations, []);
      await gone();

      // As spoken, send.
      await hold('send spoken');
      await slide('spoken-send');
      assert.equal(await caption(page), 'Release: as spoken, send');
      await page.mouse.up();
      await sent();
      assert.deepEqual(server.translations, []);
      assert.match(await terminalSent(), /send spoken/);
      await inputIs(page, '');

      // Far from the mic and every bubble: nothing is sent, the text stays.
      const from = await hold('stays here');
      await page.mouse.move(from.x - 500, from.y - 40, { steps: 5 });
      await page.mouse.up();
      await inputIs(page, 'stays here');
      await quiet('far release');
      await gone();

      // Escape, then the session changes during a hold: the bubbles go, nothing is sent anywhere.
      await hold('escaped');
      await page.keyboard.press('Escape');
      await gone();
      await page.mouse.up();
      await quiet('escape');
      const moved = await hold('never sent');
      await slide('spoken-send');
      await page.evaluate(() => [...document.querySelectorAll('#h5-tasks .h5-terminal-main')].find(node => node.textContent.includes('Shell 1')).click());
      await gone();
      await page.mouse.move(moved.x, moved.y);
      await page.mouse.up();
      await page.waitForTimeout(800);
      assert.doesNotMatch(await terminalSent(), /never sent/);
      assert.deepEqual(server.translations, []);
      await context.close();

      // Without a translator: two bubbles, a plain release sends what was said.
      server.config = { enabled: false, hasApiKey: false, review_before_send: true };
      const bare = await openPage(browser, server, { storage: CLEAR });
      await claudeOn(bare.page);
      await bare.page.locator(handle).click();
      await modeIs(bare.page, 'open');
      await settle(bare.page);
      await bare.page.evaluate(() => { window.lastWords = 'no translator'; });
      const spot = centre(await rect(bare.page, '#h5-line-mic'));
      await bare.page.mouse.move(spot.x, spot.y);
      await bare.page.mouse.down();
      await bare.page.locator('[data-voice-bubble]').first().waitFor({ timeout: 8000 });
      await bare.page.waitForTimeout(400);
      assert.deepEqual(await bare.page.evaluate(() => [...document.querySelectorAll('[data-voice-bubble]')].map(node => `${node.textContent}${node.hasAttribute('data-default') ? '*' : ''}`)), ['To input box', 'Send*']);
      await shot(bare.page, 'bubbles-two');
      // The touch sizes of the theme (the line itself is there in pointer mode only, so the page's mode is set by hand, before a new hold places the group).
      await bare.page.keyboard.press('Escape');
      await bare.page.mouse.up();
      await bare.page.locator('.h5-voice-bubbles').waitFor({ state: 'detached', timeout: 5000 });
      await bare.page.evaluate(() => { const input = document.getElementById('h5-translate-input'); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); document.documentElement.dataset.input = 'touch'; });
      await bare.page.waitForTimeout(600); // the rail is wider in touch mode, so the line moves: read its place afterwards
      const touchSpot = centre(await rect(bare.page, '#h5-line-mic'));
      await bare.page.mouse.move(touchSpot.x, touchSpot.y);
      await bare.page.mouse.down();
      await bare.page.locator('[data-voice-bubble]').first().waitFor({ timeout: 8000 });
      await bare.page.waitForTimeout(400);
      near((await rect(bare.page, '[data-voice-bubble="spoken-box"]')).height, 44, 0.5, '44px for a finger');
      assert.ok((await rect(bare.page, '.h5-voice-bubbles')).bottom <= (await rect(bare.page, '#h5-bottom')).top - 4, 'above the line');
      await shot(bare.page, 'bubbles-two-touch');
      await bare.page.evaluate(() => { document.documentElement.dataset.input = 'pointer'; });
      await bare.page.mouse.up();
      await bare.page.waitForFunction(() => window.sockets.at(-1).sent.some(item => item.includes('no translator')), null, { timeout: 8000 });
      assert.deepEqual(server.translations, []);
      await bare.context.close();
    }

    // ── The line that Claude's question folded comes back when the question is over ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { storage: CLEAR });
      await claudeOn(page);
      // The shown session's question, set in the page's state (and in the mock, so a poll says the same).
      const ask = async kind => {
        server.question = kind;
        await page.evaluate(value => {
          const state = window.H5UI.get();
          const at = state.shownTarget;
          const all = state.terminalActivity || {};
          const source = all[at.sourceKey] || {};
          window.H5UI.set({ terminalActivity: { ...all, [at.sourceKey]: { ...source, [at.taskId]: { ...source[at.taskId], [at.terminalId]: value || 'done' } } } });
        }, kind);
      };
      const stays = async (mode, label) => {
        await page.waitForTimeout(600);
        assert.equal((await place(page)).mode, mode, label);
      };
      const open = async () => {
        await page.locator(handle).click();
        await modeIs(page, 'open');
        await settle(page);
      };

      await open();
      await page.keyboard.type('keep the draft');
      await page.evaluate(() => document.getElementById('h5-translate-input').setSelectionRange(2, 2));
      await ask('select');
      await modeIs(page, 'collapsed');
      await settle(page);
      assert.equal(await focusOf(page), 'terminal');
      await ask(null);
      await modeIs(page, 'open');
      await settle(page);
      assert.equal(await focusOf(page), 'field', 'the focus is back in the field');
      assert.deepEqual(await page.evaluate(() => { const i = document.getElementById('h5-translate-input'); return [i.value, i.selectionStart, i.selectionEnd]; }), ['keep the draft', 14, 14], 'the draft, the caret at its end');

      // Two questions in a row: folded between them, open once at the end.
      await ask('select');
      await modeIs(page, 'collapsed');
      await ask(null);
      await ask('accept');
      await stays('collapsed', 'the second question keeps it folded');
      await ask(null);
      await modeIs(page, 'open');
      await settle(page);

      // Folded by the person before the question: it stays folded.
      await page.keyboard.press('Escape');
      await modeIs(page, 'collapsed');
      await settle(page);
      await ask('select');
      await page.waitForTimeout(200);
      await ask(null);
      await stays('collapsed', 'it was folded before');

      // Opened by the person during the question, then folded again: their choice wins.
      await open();
      await ask('select');
      await modeIs(page, 'collapsed');
      await settle(page);
      await open();
      await page.locator(handle).click();
      await modeIs(page, 'collapsed');
      await settle(page);
      await ask(null);
      await stays('collapsed', 'the person folded it during the question');

      // The focus was put elsewhere: it opens and leaves the focus there.
      await open();
      await ask('select');
      await modeIs(page, 'collapsed');
      await settle(page);
      await page.evaluate(() => { const other = document.createElement('input'); other.id = 'elsewhere'; document.body.appendChild(other); other.focus(); });
      await ask(null);
      await modeIs(page, 'open');
      await settle(page);
      assert.equal(await focusOf(page), 'elsewhere');
      await page.evaluate(() => document.getElementById('elsewhere').remove());

      // Another session in between: not reopened.
      await ask('select');
      await modeIs(page, 'collapsed');
      await settle(page);
      server.question = null;
      await page.locator('#h5-tasks .h5-terminal-main', { hasText: 'Shell 1' }).click();
      await page.waitForFunction(() => !document.getElementById('h5-bottom').hasAttribute('data-block'));
      await page.locator('#h5-tasks .h5-terminal-main', { hasText: 'Claude 1' }).click();
      await claudeOn(page);
      await ask(null);
      await stays('collapsed', 'the session changed in between');
      await context.close();
    }

    // ── Motion: with reduced motion no slide, an instant swap ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { reduced: true });
      await claudeOn(page);
      await page.locator(handle).click();
      assert.equal(await page.evaluate(() => document.getAnimations().filter(animation => animation.id === 'h5-motion:input-block-open').some(animation => (animation.effect.getKeyframes() || []).some(frame => frame.transform && frame.transform !== 'none'))), false, 'no slide with reduced motion');
      await modeIs(page, 'open');
      await page.keyboard.press('Escape');
      await modeIs(page, 'collapsed');
      assert.equal(await page.evaluate(() => document.getAnimations().some(animation => animation.id === 'h5-motion:input-block-close')), false, 'the exit is gone at once');
      await context.close();
    }

    // ── Where it does not apply: a shell terminal, a touch screen, a 540px window, the switch off ──
    {
      const server = { translations: [], question: null };
      const bar = page => page.evaluate(() => { const b = document.getElementById('h5-bottom'); const r = b.getBoundingClientRect(); const a = document.getElementById('h5-terminal').getBoundingClientRect(); return { block: b.hasAttribute('data-block'), position: getComputedStyle(b).position, height: r.height, top: r.top, areaBottom: a.bottom, gutter: document.querySelector('.h5-xterm:not([hidden])').getBoundingClientRect().left - a.left, shown: document.getElementById('h5-translate').getBoundingClientRect().height }; });
      // A plain shell on a computer: today's one row of 57px under the terminal.
      const shell = await openPage(browser, server, { terminal: 'Shell 1' });
      await shell.page.waitForTimeout(400);
      let b = await bar(shell.page);
      assert.equal(b.block, false, 'a shell terminal has no block');
      assert.equal(b.position, 'relative');
      near(b.height, 57, 0.5, 'today\'s 57px row');
      near(b.top, b.areaBottom, 0.5, 'right under the terminal');
      near(b.gutter, 4, 0.5, 'the terminal has its usual 4px edge');
      assert.ok(b.shown >= 36, 'the draft box is shown');
      assert.equal(await shell.page.locator('#h5-input-block-show').count(), 0);
      await shell.context.close();
      // A touch screen: the draft box and two rows as today.
      const touch = await openPage(browser, server, { touch: true, viewport: { width: 390, height: 844 } });
      await touch.page.waitForTimeout(400);
      b = await bar(touch.page);
      assert.equal(b.block, false, 'a touch screen keeps the bar');
      assert.equal(await touch.page.locator('#h5-keys').count(), 1, 'with its key row');
      await touch.context.close();
      // A 540px window: the area is under 560px.
      const narrow = await openPage(browser, server, { viewport: { width: 540, height: 720 } });
      await narrow.page.waitForTimeout(400);
      b = await bar(narrow.page);
      assert.equal(b.block, false, 'a 540px window keeps the bar');
      assert.equal(await narrow.page.locator('#h5-input-block-show').count(), 0);
      await narrow.context.close();
      // The switch: in the header's More menu; off keeps today's bar, on brings the block back.
      const sw = await openPage(browser, server);
      await claudeOn(sw.page);
      const resizeCount = (await resizesOf(sw.page)).length;
      await sw.page.locator('#h5-header-more').click();
      const ids = await sw.page.locator('#h5-header-more-menu [role="menuitem"], #h5-header-more-menu [role="menuitemcheckbox"]').evaluateAll(items => items.map(node => node.id));
      assert.deepEqual(ids.filter(id => /mouse|handle|vscode|workflow/.test(id)), [], `no handle, VS Code or workflow entry (${ids.join(', ')})`);
      assert.ok(ids.includes('h5-input-block'), 'the switch is in the menu');
      const row = sw.page.locator('#h5-input-block');
      assert.equal(await row.getAttribute('aria-checked'), 'true', 'on by default');
      assert.match(await row.innerText(), /Input block on the left edge/);
      assert.equal((await row.innerText()).trim(), 'Input block on the left edge', 'one line, without the explanation');
      assert.match(await row.getAttribute('title'), /^Off: the input bar stays at the bottom\./, 'the explanation is the tooltip');
      assert.equal(await row.evaluate(node => node.offsetHeight), 30, 'a dense menu row with a pointer');
      await row.click();
      await sw.page.waitForFunction(() => !document.getElementById('h5-bottom').hasAttribute('data-block'));
      assert.equal(await row.getAttribute('aria-checked'), 'false');
      assert.equal(await sw.page.evaluate(() => localStorage.getItem('h5-input-block')), 'off', 'kept for this device');
      await sw.page.keyboard.press('Escape');
      await sw.page.waitForTimeout(400);
      b = await bar(sw.page);
      near(b.height, 57, 0.5, 'off: today\'s row');
      assert.deepEqual(await sw.page.evaluate(() => { const style = document.getElementById('h5-bottom').style; return [style.left, style.right, style.bottom]; }), ['', '', ''], 'the block\'s inline place is cleared');
      assert.ok((await resizesOf(sw.page)).length > resizeCount, 'turning the mode off refits the terminal');
      await sw.page.locator('#h5-header-more').click();
      await sw.page.locator('#h5-input-block').click();
      await sw.page.waitForFunction(() => document.getElementById('h5-bottom').hasAttribute('data-block'));
      assert.equal(await sw.page.evaluate(() => localStorage.getItem('h5-input-block')), null, 'on again: the key is gone');
      await sw.page.keyboard.press('Escape');
      await sw.context.close();
      // A page that starts with the switch off.
      const off = await openPage(browser, server, { storage: { 'h5-input-block': 'off' } });
      await off.page.waitForTimeout(400);
      assert.equal((await bar(off.page)).block, false, 'a stored off keeps the bar from the start');
      await off.context.close();
    }

    assert.deepEqual(pageErrors, [], 'no page errors');
    console.log('input line browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
