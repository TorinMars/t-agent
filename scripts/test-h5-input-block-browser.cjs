// The input block on the left edge (Terminal.jsx `InputBlockControls`, scripts/h5-shell/input-block.mjs; "The input block on the left edge" in
// docs/design/page-terminal-and-bottom-bar.md) in real headless Chromium with a real mouse and keyboard, the API mocked and the page's real xterm on a fake WebSocket.
// On a computer (1280 x 720, no touch) in a Claude terminal: the bottom input bar is not drawn; a 20 x 56px block sits on the left edge of the terminal area, 96px above its
// bottom, the terminal has the whole height and a 24px gutter on its left; a click opens the box (from the block to the right edge, 56px at one line, the focus in its
// field); typing and sending keep it open with the focus in the field; a draft growing upward keeps the bottom edge; Esc in the field and the collapse button fold it and the
// focus goes to the terminal, Esc in the terminal does not fold it; the draft is kept (a dot on the block); the block and the box's strip drag up and down only (a press
// of less than 4px is a click), the distance is stored on this device and survives a reload, a shorter window clamps only what is shown, Escape puts a drag back; the mouse
// handle on the right at the same height gives the box a 56px right inset (none at another height), on the left edge the block stays 8px clear of it; Claude's question folds
// an open box and does not open it again; the shortcut Ctrl+; opens it; a shell terminal, a touch screen, a 540px window and the switch turned off keep today's
// bottom bar; the browser request card of the session shown stays clear of the block and the box (collapsed, open, a three-line draft, a growing box, the box dragged up, a
// short window) with its buttons clickable; no PTY resize while the box opens, types, folds and drags (only the mode turning on does one). H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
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
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen?.(); } }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
      emit(data) { this.onmessage?.({ data }); }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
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
    if (url.pathname === '/api/translate/config') return json({ review_before_send: false });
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
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `input-block-${name}.png`) }); } };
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
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ── 1280 x 720, a mouse: collapsed, expanded, typing, sending, folding ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.input), 'pointer', 'a mouse and no touch screen is the pointer mode');
      await claudeOn(page);
      await handleShown(page);
      await modeIs(page, 'collapsed');

      // The block: 20 x 56, on the left edge of the terminal area, 96px above its bottom, no bottom bar, the terminal at the whole height with a 24px gutter.
      const collapsed = await place(page);
      near(collapsed.b.width, 20, 0.5, 'the block is 20px wide');
      near(collapsed.b.height, 56, 0.5, 'the block is 56px high');
      near(collapsed.b.left, collapsed.a.left, 0.5, 'the block is docked to the terminal area\'s left edge');
      near(collapsed.bottom, 96, 0.5, 'the block is 96px above the bottom by default');
      const layout = await page.evaluate(() => {
        const app = document.getElementById('h5-app').getBoundingClientRect();
        const box = document.getElementById('h5-terminal').getBoundingClientRect();
        const term = document.querySelector('.h5-xterm:not([hidden])').getBoundingClientRect();
        const bar = document.getElementById('h5-bottom');
        const style = getComputedStyle(bar);
        return { appBottom: app.bottom, areaBottom: box.bottom, gutter: term.left - box.left, termHeight: term.height, boxHeight: box.height, position: style.position, radius: style.borderTopRightRadius + ' ' + style.borderTopLeftRadius,
          field: getComputedStyle(document.getElementById('h5-translate')).maxHeight, fieldHeight: document.getElementById('h5-translate').getBoundingClientRect().height, tools: getComputedStyle(document.getElementById('h5-actions')).display,
          keys: document.querySelectorAll('#h5-keys').length, rows: Math.round(term.height) };
      });
      near(layout.areaBottom, layout.appBottom, 0.5, 'no bottom bar: the terminal area reaches the bottom of the page');
      near(layout.gutter, 24, 0.5, 'the terminal keeps a 24px gutter on its left');
      near(layout.termHeight, layout.boxHeight - 6, 1, 'the terminal has the full height of its box');
      assert.equal(layout.position, 'absolute', 'the bar floats over the terminal and reserves nothing');
      assert.equal(layout.radius, '8px 0px', 'the block has 8px corners on its free (right) side only');
      assert.equal(layout.field, '0px', 'the draft box is hidden with no height, not display none');
      assert.equal(layout.fieldHeight, 0);
      assert.equal(layout.tools, 'none', 'the tools are hidden while collapsed');
      const showButton = page.locator('#h5-input-block-show');
      assert.equal(await showButton.getAttribute('aria-label'), 'Show the input box');
      assert.match(await showButton.getAttribute('title'), /^Show the input box \(Ctrl\+;\)$/);
      assert.equal(await page.locator('.h5-ib-dot').count(), 0, 'no dot without a draft');
      await shot(page, 'collapsed');

      // From now on the PTY gets no resize message at all (opening, typing, folding and dragging do not refit the terminal).
      const before = (await resizesOf(page)).length;
      assert.ok(before >= 1, 'the mode turning on resized the terminal');

      // A click opens the box: from the block to the right edge, 56px, the focus in its field, with an animation of ours (a slide and a fade).
      await showButton.click();
      assert.ok(await page.evaluate(() => document.getAnimations().some(animation => animation.id === 'h5-motion:input-block-open')), 'the box slides and fades in');
      await modeIs(page, 'open');
      await settle(page);
      const open = await place(page);
      near(open.b.left, open.a.left, 0.5, 'the open box starts at the block');
      near(open.b.right, open.a.right, 0.5, 'and goes to the right edge of the terminal area');
      const cell = await cellOf(page);
      assert.ok(cell > 8 && cell < 40, `the terminal's row height is measured (${cell}px)`);
      near(open.b.height, Math.max(3 * cell, 40), 0.5, `it is as high as Claude's prompt box, three terminal rows (3 x ${cell}px), at one line`);
      near(open.bottom, 96, 0.5, 'its bottom edge is where the block\'s was');
      assert.equal(await focusOf(page), 'field', 'the box takes the focus when it opens');
      const parts = await page.evaluate(() => {
        const r = id => { const n = document.getElementById(id); const b = n.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height, display: getComputedStyle(n).display }; };
        const send = document.getElementById('h5-translate-button').getBoundingClientRect();
        const field = r('h5-translate');
        const names = [...document.querySelectorAll('#h5-actions > button, #h5-actions > label')].map(node => node.id);
        return { collapse: r('h5-input-block-collapse'), grip: r('h5-input-block-grip'), show: r('h5-input-block-show'), field, send, names, band: r('h5-bottom'),
          fieldStyle: { radius: getComputedStyle(document.getElementById('h5-translate')).borderRadius, ring: getComputedStyle(document.getElementById('h5-translate')).boxShadow },
          placeholder: document.getElementById('h5-translate-input').placeholder, elevation: getComputedStyle(document.getElementById('h5-bottom')).boxShadow };
      });
      assert.equal(parts.show.display, 'none', 'the block button is gone while open');
      near(parts.collapse.width, parts.collapse.height, 0.5, 'the collapse button is square');
      near(parts.grip.width, 16, 0.5, 'the drag strip is 16px wide');
      near(parts.grip.height, open.b.height, 0.5, 'and the full height of the box');
      assert.ok(parts.collapse.right <= parts.grip.left + 0.5 && parts.grip.right <= parts.field.left + 5, 'the collapse button, the strip and the field in that order');
      assert.ok(parts.field.height >= 32 && parts.field.height <= 40, `the draft field is between 32 and 40px high (${parts.field.height})`);
      near(parts.field.top - open.b.top, open.b.bottom - parts.field.bottom, 0.5, 'the field is centred in the box at one line');
      near(parts.collapse.height, parts.field.height, 0.5, 'the collapse button is as high as the field');
      near(parts.send.height, parts.field.height, 0.5, 'Send is as high as the field');
      assert.ok(parts.send.left > parts.field.right && parts.send.right <= open.b.right, 'Send is the last control, inside the box');
      assert.deepEqual(parts.names, ['h5-image', 'h5-voice', 'h5-commands', 'h5-design', 'h5-cycle', 'h5-more', 'h5-translate-button'], 'today\'s icon buttons in today\'s order, then Send');
      assert.equal(parts.placeholder, 'Chinese → English, then send', 'today\'s placeholder');
      assert.equal(await page.locator('#h5-input-block-collapse').getAttribute('aria-label'), 'Collapse the input box');
      await shot(page, 'expanded');
      assert.equal((await resizesOf(page)).length, before, 'opening the box sends no resize');

      // Typing and sending: the mocked translation is sent as today (translate, then Enter), the box stays open and the focus stays in the field.
      await page.keyboard.type('hello box');
      assert.equal(await page.inputValue('#h5-translate-input'), 'hello box');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => window.sockets.at(-1).sent.some(item => item.includes('Translated text')));
      await page.waitForFunction(() => window.sockets.at(-1).sent.includes('\r'));
      assert.deepEqual(server.translations, ['hello box']);
      assert.equal(await page.inputValue('#h5-translate-input'), '', 'the field is empty after the send');
      assert.equal(await focusOf(page), 'field', 'after a send the focus stays in the field');
      assert.equal((await place(page)).mode, 'open', 'and the box stays open');
      // Option/Alt+Enter sends as typed, the Send button translates and sends; both keep the box open and the focus in the field.
      await page.keyboard.type('as typed');
      await page.keyboard.press('Alt+Enter');
      await page.waitForFunction(() => window.sockets.at(-1).sent.some(item => item.includes('as typed')));
      assert.equal(await focusOf(page), 'field');
      await page.keyboard.type('by button');
      await page.locator('#h5-translate-button').click();
      await page.waitForFunction(() => window.sockets.at(-1).sent.filter(item => item.includes('Translated text')).length >= 2);
      assert.equal(await focusOf(page), 'field', 'the Send button keeps the focus in the field');
      assert.equal((await place(page)).mode, 'open');

      // A draft of several lines grows UPWARD with the bottom edge fixed (Shift+Enter is a new line).
      const one = await place(page);
      await page.keyboard.type('line one');
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('line two');
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('line three');
      await page.waitForTimeout(100);
      const three = await place(page);
      assert.ok(three.b.height > one.b.height + 30, `the box grows with its lines (${one.b.height} -> ${three.b.height})`);
      near(three.b.bottom, one.b.bottom, 0.5, 'the bottom edge does not move');
      assert.ok(three.b.top < one.b.top - 30, 'the top edge moves up');
      const grip3 = await rect(page, '#h5-input-block-grip');
      near(grip3.height, three.b.height, 0.5, 'the drag strip stays the full height of the box');
      const collapseBottom = (await rect(page, '#h5-input-block-collapse')).bottom;
      near(collapseBottom, three.b.bottom - (one.b.height - parts.field.height) / 2, 0.5, 'the collapse button stays on the bottom line');
      await shot(page, 'expanded-text');
      assert.equal((await resizesOf(page)).length, before, 'typing and growing send no resize');

      // Esc in the field folds the box into the block, the focus goes to the terminal and the draft is kept (a dot on the block).
      await page.keyboard.press('Escape');
      await modeIs(page, 'collapsed');
      await settle(page);
      assert.equal(await focusOf(page), 'terminal', 'after a fold the focus goes to the terminal');
      assert.equal(await page.inputValue('#h5-translate-input'), 'line one\nline two\nline three', 'the draft survives the fold');
      assert.equal(await page.locator('.h5-ib-dot').count(), 1, 'a dot on the block shows the kept draft');
      assert.match(await showButton.getAttribute('title'), /^Show the input box \(draft kept\) \(Ctrl\+;\)$/);
      near((await place(page)).bottom, 96, 0.5, 'the block is where the box was');
      await shot(page, 'collapsed-draft');

      // The block opens it again with the draft; Esc with the focus in the TERMINAL does not fold it (it goes to the program).
      await showButton.click();
      await modeIs(page, 'open');
      await settle(page);
      assert.equal(await page.inputValue('#h5-translate-input'), 'line one\nline two\nline three');
      await page.evaluate(() => document.querySelector('.h5-xterm:not([hidden]) textarea').focus());
      assert.equal(await focusOf(page), 'terminal');
      const escapes = (await sentOf(page)).filter(item => item === '\x1b').length;
      await page.keyboard.press('Escape');
      await page.waitForFunction(count => window.sockets.at(-1).sent.filter(item => item === '\x1b').length === count + 1, escapes);
      assert.equal((await place(page)).mode, 'open', 'Esc in the terminal is the terminal\'s: the box stays open');
      // The collapse button folds it and the focus goes to the terminal.
      await page.locator('#h5-input-block-collapse').click();
      await modeIs(page, 'collapsed');
      await settle(page);
      assert.equal(await focusOf(page), 'terminal', 'the collapse button gives the focus to the terminal');
      assert.equal((await resizesOf(page)).length, before, 'folding sends no resize');

      // The shortcut: Ctrl+; from the terminal opens the box and focuses the field; typed again it only focuses.
      await page.evaluate(() => document.querySelector('.h5-xterm:not([hidden]) textarea').focus());
      const typedBefore = (await sentOf(page)).length;
      await page.keyboard.press('Control+;');
      await modeIs(page, 'open');
      await settle(page);
      assert.equal(await focusOf(page), 'field', 'Ctrl+; opens the box and focuses the field');
      assert.equal((await sentOf(page)).length, typedBefore, 'the terminal got nothing from the shortcut');
      await page.keyboard.press('Escape');
      await modeIs(page, 'collapsed');
      await settle(page);
      await page.evaluate(() => { document.getElementById('h5-translate-input').value = ''; document.getElementById('h5-translate-input').dispatchEvent(new Event('input', { bubbles: true })); });
      assert.equal((await resizesOf(page)).length, before, 'no resize through all of this');
      await context.close();
    }

    // ── The height of the box: three terminal rows, like Claude Code's own prompt box; it follows the font size; nothing resizes the terminal for it ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server);
      await claudeOn(page);
      await modeIs(page, 'collapsed');
      const sendFont = size => page.evaluate(value => { window.terms.at(-1).options.fontSize = value; }, size);
      const boxNow = () => page.evaluate(() => {
        const bar = document.getElementById('h5-bottom');
        const field = document.getElementById('h5-translate').getBoundingClientRect();
        const style = getComputedStyle(bar);
        return { height: bar.getBoundingClientRect().height, bottom: bar.getBoundingClientRect().bottom, field: field.height, pad: parseFloat(style.paddingTop), padBottom: parseFloat(style.paddingBottom) };
      });
      // A Claude-like prompt in the real terminal: a top rule, the "❯" row and a bottom rule (three rows), once in the last three rows and once higher up.
      const drawPrompt = (rowFrom) => page.evaluate(first => {
        const term = window.terms.at(-1);
        const rule = '\u2500'.repeat(term.cols - 2);
        term.write(`\x1b[${first};1H${rule}\x1b[${first + 1};1H\u276f \x1b[2mTry "fix lint errors"\x1b[0m\x1b[${first + 2};1H${rule}`);
      }, rowFrom);
      const rows = await page.evaluate(() => window.terms.at(-1).rows);
      await drawPrompt(rows - 2);
      await drawPrompt(rows - 12);
      await page.waitForTimeout(200);
      // Put the box on the last three rows: its distance from the area's bottom is the screen's bottom edge's.
      const gap = await page.evaluate(() => document.getElementById('h5-terminal').getBoundingClientRect().bottom - document.querySelector('.h5-xterm:not([hidden]) .xterm-screen').getBoundingClientRect().bottom);
      await page.evaluate(([key, value]) => localStorage.setItem(key, value), [PLACE, String(Math.round(gap))]);
      await reload(page);
      await drawPrompt(rows - 2);
      await drawPrompt(rows - 12);
      await claudeOn(page);
      const before = (await resizesOf(page)).length;
      await page.locator('#h5-input-block-show').click();
      await modeIs(page, 'open');
      await settle(page);
      const lastRows = await page.evaluate(count => { const list = [...document.querySelectorAll('.h5-xterm:not([hidden]) .xterm-rows > div')]; const a = list[list.length - 3].getBoundingClientRect(); const b = list[list.length - 1].getBoundingClientRect(); return { top: a.top, bottom: b.bottom, height: b.bottom - a.top }; });
      const cell = await cellOf(page);
      const one = await place(page);
      near(one.b.height, lastRows.height, 0.5, `the box is exactly as high as the three rows of a Claude prompt (${lastRows.height}px)`);
      near(one.b.top, lastRows.top, 1.5, 'and it covers those three rows from the top rule to the bottom rule');
      near(one.b.bottom, lastRows.bottom, 1.5, 'to the bottom rule');
      await shot(page, 'height-3-rows');
      assert.equal((await resizesOf(page)).length, before, 'opening the box does not resize the terminal');
      // Two font sizes and the default: the box follows the cell height at the next measure, keeps its bottom edge, and the input block adds no resize message.
      const bottomEdge = (await boxNow()).bottom;
      for (const size of [9, 22, 13]) {
        await sendFont(size);
        await page.waitForFunction(([want, edge]) => {
          const row = document.querySelector('.h5-xterm:not([hidden]) .xterm-rows > div');
          const bar = document.getElementById('h5-bottom');
          return row && Math.abs(bar.getBoundingClientRect().height - Math.max(3 * row.getBoundingClientRect().height, 40)) < 0.6 && Math.abs(bar.getBoundingClientRect().bottom - edge) < 0.6;
        }, [size, bottomEdge], { timeout: 4000 });
        const c = await cellOf(page);
        const now = await boxNow();
        near(now.height, Math.max(3 * c, 40), 0.5, `font ${size}px: the box is three rows of ${c}px (at least 40px)`);
        assert.ok(now.field >= 32 && now.field <= 40, `font ${size}px: the field stays between 32 and 40px (${now.field})`);
        near(now.pad, now.padBottom, 0.01, `font ${size}px: the same room above and below the field`);
        near(now.height, now.field + 2 * now.pad, 0.5, `font ${size}px: the box is the field and its room`);
        near(now.bottom, bottomEdge, 0.5, `font ${size}px: the bottom edge does not move`);
        if (size === 9) assert.ok(3 * c < 40 && now.height === 40, `font 9px: three rows (${3 * c}px) are lower than the controls need, so the box is 40px`);
        if (size === 22) { assert.ok(3 * c > 56, 'font 22px: three rows are higher than today\'s 56px'); near(now.field, 40, 0.01, 'font 22px: the field is 40px'); }
        assert.equal((await resizesOf(page)).length, before, `font ${size}px: the box measuring again sends no resize`);
        await page.locator('#h5-input-block-collapse').hover();
      }
      // A draft of several lines adds its growth on top of the three rows, the bottom edge stays; a very long one stops at half of the page's height.
      await page.locator('#h5-translate-input').focus();
      const base = await boxNow();
      for (let i = 0; i < 3; i++) { await page.keyboard.type(`line ${i}`); if (i < 2) await page.keyboard.press('Shift+Enter'); }
      await page.waitForTimeout(100);
      const grown = await boxNow();
      near(grown.height, grown.field + 2 * grown.pad, 0.5, 'a three-line draft: the box is the field and its room');
      assert.ok(grown.field > base.field + 20, `the field grows with the lines (${base.field} -> ${grown.field})`);
      near(grown.pad, base.pad, 0.01, 'the room above and below the field stays');
      near(grown.bottom, bottomEdge, 0.5, 'the bottom edge stays while the draft grows');
      for (let i = 0; i < 60; i++) await page.keyboard.press('Shift+Enter');
      await page.waitForTimeout(150);
      const capped = await boxNow();
      assert.ok(capped.field <= 720 * 0.5 + 0.5, `the field stops at half of the window's height (${capped.field}px)`);
      assert.ok(capped.field > 300, 'and it does reach it');
      near(capped.bottom, bottomEdge, 0.5, 'the bottom edge stays at the cap');
      assert.equal((await resizesOf(page)).length, before, 'growing sends no resize');
      // While the fallback is in force (no measure yet) the box is today's 56px: the pure rule is in test/input-block.test.js.
      await page.evaluate(() => { const input = document.getElementById('h5-translate-input'); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); });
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
      // A press that moves under 4px is a click: the block opens.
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
      // A drag of the block: up 80px, sideways 60px: only the vertical part counts.
      at = centre((await place(page)).b);
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.mouse.move(at.x + 60, at.y - 40, { steps: 6 });
      assert.equal(await page.evaluate(() => document.getElementById('h5-bottom').hasAttribute('data-dragging')), true, 'a drag is on');
      await page.mouse.move(at.x + 60, at.y - 80, { steps: 6 });
      await page.mouse.up();
      let now = await place(page);
      near(now.bottom, 176, 1, 'the block moved up 80px');
      near(now.b.left, start.a.left, 0.5, 'and not sideways');
      assert.equal(now.mode, 'collapsed', 'a drag does not open the block (the click that ends it is dropped)');
      assert.equal(await stored(page), '176', 'the distance is stored as one integer');
      assert.equal(await page.evaluate(() => document.getElementById('h5-bottom').hasAttribute('data-dragging')), false);
      // Escape during a drag puts it back and stores nothing new.
      at = centre(now.b);
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.mouse.move(at.x, at.y + 100, { steps: 6 });
      near((await place(page)).bottom, 76, 1, 'the block follows the pointer down');
      await page.keyboard.press('Escape');
      near((await place(page)).bottom, 176, 1, 'Escape puts the block back');
      await page.mouse.up();
      assert.equal(await stored(page), '176');
      assert.equal((await place(page)).mode, 'collapsed', 'Escape during a drag folds nothing');
      // Open it: the box is at the same distance; drag it by its strip: down 50px.
      await page.locator('#h5-input-block-show').click();
      await modeIs(page, 'open');
      await settle(page);
      near((await place(page)).bottom, 176, 1, 'the open box has the same bottom edge');
      const grip = await rect(page, '#h5-input-block-grip');
      await dragFrom(page, centre(grip), 50);
      now = await place(page);
      near(now.bottom, 126, 1, 'the strip moved the box down 50px');
      assert.equal(now.mode, 'open', 'dragging the strip does not fold the box');
      assert.equal(await stored(page), '126');
      near(now.b.right, now.a.right, 0.5, 'still to the right edge');
      // Dragging past the top stops at the top of the area; past the bottom at 0.
      await dragFrom(page, centre(await rect(page, '#h5-input-block-grip')), -900, { steps: 12 });
      now = await place(page);
      near(now.b.top, now.a.top, 1, 'the top of the box stops at the top of the terminal area');
      await dragFrom(page, centre(await rect(page, '#h5-input-block-grip')), 900, { steps: 12 });
      now = await place(page);
      near(now.bottom, 0, 0.5, 'the bottom edge stops at the bottom of the area');
      await dragFrom(page, centre(await rect(page, '#h5-input-block-grip')), -150);
      near((await place(page)).bottom, 150, 1);
      assert.equal(await stored(page), '150');
      await page.keyboard.press('Escape');
      await modeIs(page, 'collapsed');
      await settle(page);
      assert.equal((await resizesOf(page)).length, before, 'dragging, opening and folding never resized the terminal');
      // A shorter window: only what is SHOWN is clamped; the stored value stays and comes back when the window grows.
      await dragFrom(page, centre((await place(page)).b), -250);
      assert.equal(await stored(page), '400');
      await page.setViewportSize({ width: 1280, height: 420 });
      await page.waitForTimeout(300);
      now = await place(page);
      assert.ok(now.bottom < 400 && now.b.top >= now.a.top - 0.5, `shown clamped inside the shorter area (${now.bottom})`);
      assert.equal(await stored(page), '400', 'the stored value stays');
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.waitForTimeout(300);
      near((await place(page)).bottom, 400, 1, 'the stored distance comes back when the window grows again');
      // A drag in the short window stores the SHOWN value.
      await page.setViewportSize({ width: 1280, height: 420 });
      await page.waitForTimeout(300);
      const short = await place(page);
      await dragFrom(page, centre(short.b), 20);
      assert.equal(await stored(page), String(Math.round(short.bottom - 20)), 'a drag stores the shown value');
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.waitForTimeout(200);
      // The distance survives a reload.
      await page.evaluate(key => localStorage.setItem(key, '222'), PLACE);
      await reload(page);
      await claudeOn(page);
      near((await place(page)).bottom, 222, 1, 'the stored distance is used after a reload');
      await context.close();
      // A bad stored value gives the default.
      for (const bad of ['abc', '-5', '12.5', '']) {
        const second = await openPage(browser, server, { storage: { [PLACE]: bad } });
        await claudeOn(second.page);
        near((await place(second.page)).bottom, 96, 0.5, `a stored "${bad}" gives 96`);
        await second.context.close();
      }
    }

    // ── The mouse handle: on the right at the same height the box leaves 56px; on the left edge the block stays 8px clear ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server);
      await claudeOn(page);
      await handleShown(page);
      const handle = await rect(page, '#h5-mouse-handle');
      near(handle.width, 44, 0.5, 'the handle keeps its 44px touch box');
      near(handle.height, 56, 0.5, 'and its 56px height');
      await page.locator('#h5-input-block-show').click();
      await modeIs(page, 'open');
      await settle(page);
      let now = await place(page);
      near(now.b.right, now.a.right, 0.5, 'at the default place the box and the handle do not overlap vertically: no inset');
      // Down to the handle's height: the box takes a 56px right inset at once.
      const target = Math.round(now.a.bottom - (handle.top + handle.height / 2) - 28);
      await dragFrom(page, centre(await rect(page, '#h5-input-block-grip')), now.bottom - target);
      now = await place(page);
      near(now.bottom, target, 1);
      near(now.a.right - now.b.right, 56, 0.5, 'a box at the handle\'s height leaves 56px on its right, so Send is never under the handle');
      const send = await rect(page, '#h5-translate-button');
      const h2 = await rect(page, '#h5-mouse-handle');
      assert.ok(send.right <= h2.left - 11, 'Send is left of the handle');
      assert.equal(await page.evaluate(() => document.getElementById('h5-mouse-handle').getBoundingClientRect().width), 44);
      // The handle stays above the box (its own layer): the element under its middle is the handle.
      assert.equal(await page.evaluate(([x, y]) => (document.elementFromPoint(x, y).closest('#h5-mouse-handle') ? 'handle' : 'other'), [h2.left + 22, h2.top + 28]), 'handle');
      // Back above it: no inset.
      await dragFrom(page, centre(await rect(page, '#h5-input-block-grip')), -120);
      now = await place(page);
      near(now.a.right - now.b.right, 0, 0.5, 'at another height there is no inset');
      await context.close();

      // The handle on the left edge (its stored place): the block is not within 8px of its touch box, also when the stored distance would put it there.
      const left = await openPage(browser, server, { storage: { 'h5-mouse-handle': JSON.stringify({ x: 0, y: 0.8 }) } });
      await claudeOn(left.page);
      await handleShown(left.page);
      await modeIs(left.page, 'collapsed');
      const hb = await rect(left.page, '#h5-mouse-handle');
      assert.ok(hb.left - (await area(left.page)).left < 5, `the handle is on the left edge of the terminal area (${hb.left})`);
      const clear = async label => {
        const p = await place(left.page);
        const h = await rect(left.page, '#h5-mouse-handle');
        assert.ok(p.b.bottom <= h.top - 8 + 0.5 || p.b.top >= h.bottom + 8 - 0.5, `${label}: the block is 8px clear of the handle (${JSON.stringify({ block: [p.b.top, p.b.bottom], handle: [h.top, h.bottom] })})`);
      };
      await clear('placed');
      const inHandle = Math.round((await area(left.page)).bottom - (hb.top + hb.height / 2) - 28);
      await left.page.evaluate(([key, value]) => localStorage.setItem(key, value), [PLACE, String(inHandle)]);
      await reload(left.page);
      await claudeOn(left.page);
      await handleShown(left.page);
      await clear('a stored place on the handle');
      assert.equal(await stored(left.page), String(inHandle), 'the stored value is not changed by it');
      // Dragging the block toward the handle stops 8px short, whichever side it comes from; dragging past it jumps over.
      for (const dy of [-60, 60]) {
        const p = await place(left.page);
        const h = await rect(left.page, '#h5-mouse-handle');
        const startY = dy < 0 ? h.bottom + 100 : h.top - 100; // a block 100px away on the side it comes from
        const wanted = Math.round((await area(left.page)).bottom - (startY + 28));
        await left.page.evaluate(([key, value]) => localStorage.setItem(key, value), [PLACE, String(wanted)]);
        await reload(left.page);
        await claudeOn(left.page);
        await handleShown(left.page);
        const b = (await place(left.page)).b;
        const from = centre(b);
        await left.page.mouse.move(from.x, from.y);
        await left.page.mouse.down();
        const steps = 12;
        for (let i = 1; i <= steps; i += 1) {
          await left.page.mouse.move(from.x, from.y + (dy * 3 * i) / steps);
          await clear(`dragging (${dy})`);
        }
        await left.page.mouse.up();
        assert.ok(p, 'ran');
      }
      await left.context.close();
    }

    // ── Claude's question folds an open box and shows no bottom bar; it does not open again ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server);
      await claudeOn(page);
      await page.locator('#h5-input-block-show').click();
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
      near(q.b.width, 20, 0.5, 'the block stays at the edge, no bottom bar');
      near(q.a.bottom, (await rect(page, '#h5-app')).bottom, 0.5, 'and the terminal keeps the full height');
      assert.equal(await page.inputValue('#h5-translate-input'), 'keep me', 'the draft is kept');
      server.question = null;
      await page.evaluate(() => { const visibility = value => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value }); document.dispatchEvent(new Event('visibilitychange')); }; visibility('hidden'); visibility('visible'); });
      await page.waitForFunction(() => { const state = window.H5UI.get(); const t = state.shownTarget; const now = t && state.terminalActivity && state.terminalActivity[t.sourceKey] && state.terminalActivity[t.sourceKey][t.taskId]; return !(now && now[t.terminalId] === 'select'); }, null, { timeout: 5000 });
      await page.waitForTimeout(600);
      assert.equal((await place(page)).mode, 'collapsed', 'it does not open again by itself');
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
      // Open at one line: the box (56px, 96px from the bottom) is full width; the card sits above it.
      await page.locator('#h5-input-block-show').click();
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
      assert.ok(three.bar.top < open.bar.top - 30, 'the box did grow');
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
      await high.page.locator('#h5-input-block-show').click();
      await modeIs(high.page, 'open');
      await settle(high.page);
      const under = await cardKit(high.page, highServer).check('open and high', 8);
      assert.ok(under.card.top >= under.bar.bottom + 0.5, 'open and high: the card is under the box');
      await high.context.close();
      // A window too short for the card and the box: the card is on top, inside the area, its buttons work (the box's own controls are then partly under it).
      const shortServer = { translations: [], question: null, answers: [] };
      const short = await openPage(browser, shortServer, { requests: true, viewport: { width: 1280, height: 330 } });
      await claudeOn(short.page);
      await short.page.locator('#h5-input-block-show').click();
      await modeIs(short.page, 'open');
      await settle(short.page);
      const tight = await cardKit(short.page, shortServer).check('short window', null, { overlap: true });
      assert.equal(tight.over, '4', 'a short window: the card is the layer on top');
      await short.context.close();
    }

    // ── The saved commands list and the More menu open in a sensible place; a command keeps the box open with the focus in the field ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server);
      await claudeOn(page);
      await page.locator('#h5-input-block-show').click();
      await modeIs(page, 'open');
      await settle(page);
      const band = await rect(page, '#h5-bottom');
      await page.locator('#h5-commands').click();
      const list = await rect(page, '.h5-add-menu');
      const button = await rect(page, '#h5-commands');
      assert.ok(list && list.bottom <= band.top + 0.5, `the saved commands list opens above the box (${JSON.stringify({ list, band })})`);
      assert.ok(list.left >= band.left - 0.5 && list.right <= band.right + 0.5 && list.top >= 0, 'inside the area');
      assert.ok(list.left <= button.left + 1 && list.right >= button.left, 'above its button');
      await shot(page, 'commands');
      // The first Escape closes the list, the box stays; the next one folds the box.
      await page.keyboard.press('Escape');
      await page.locator('.h5-add-menu').waitFor({ state: 'detached' });
      assert.equal((await place(page)).mode, 'open', 'the first Escape closes the list only');
      assert.equal(await focusOf(page), 'field');
      await page.locator('#h5-commands').click();
      await page.locator('.h5-add-menu-command', { hasText: '/compact' }).first().click();
      await page.waitForFunction(() => window.sockets.at(-1).sent.some(item => item.includes('/compact')));
      assert.equal(await focusOf(page), 'field', 'a command from the list keeps the focus in the field');
      assert.equal((await place(page)).mode, 'open', 'and the box open');
      await page.locator('#h5-more').click();
      const menu = await rect(page, '#h5-more-menu .MuiPaper-root');
      const more = await rect(page, '#h5-more');
      assert.ok(menu && menu.right <= 1280 && menu.left >= 0 && menu.bottom <= more.top + 1 + 600, 'the More menu is on the page');
      assert.ok(menu.width > 200, 'with its items');
      await shot(page, 'more');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      assert.equal((await place(page)).mode, 'open', 'Escape in the More menu closes the menu only');
      await context.close();
    }

    // ── Motion: with reduced motion no slide, an instant swap ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { reduced: true });
      await claudeOn(page);
      await page.locator('#h5-input-block-show').click();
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
    console.log('input block browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
