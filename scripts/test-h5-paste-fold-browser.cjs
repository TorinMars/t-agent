// A long paste in the text box of the bottom bar folds into a marker ("Pasted text in the text box" in docs/design/page-terminal-and-bottom-bar.md), in real
// Chromium with the real xterm, on a computer (1280) and a phone (390, touch); the server and the terminal socket are mocked (no data folder is used).
// Checks: a 60-line paste and a dropped one show a marker and leave the box one line high; a short paste is left to the browser; Backspace and Delete take the
// marker with its block and undo brings both back; the send arrow sends the full text as one bracketed paste, indentation kept; the block is not in the
// translation request and is back in what is sent (also when the translator loses the marker, and after "Review before sending"); switching the session and
// back keeps marker and block. H5_SHOT_DIR=<dir> saves paste-fold-desktop.png and paste-fold-phone.png.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const CJK = '\u770b\u770b'; // Chinese typed by the person, written with escapes
const TASKS = [{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }];
const TERMINALS = { 1: [{ terminal_id: 'h5-default', title: 'Terminal 1' }, { terminal_id: 'second', title: 'Terminal 2' }] };
const DESKTOP = { viewport: { width: 1280, height: 800 } };
const TOUCH = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148' };
const BLOCK = Array.from({ length: 60 }, (_, i) => `${i % 3 ? '    ' : ''}const value${i} = ${i};${i === 7 ? '\n\n\tif  (a)  b();' : ''}`).join('\n');
const MARKER = `[Pasted text #1 +${BLOCK.split('\n').length - 1} lines]`;
const sentBlock = BLOCK.replace(/\n/g, '\r');
const requests = [];
const pageErrors = [];
let reviewSwitch = false;
let translation = text => text.replace(CJK, 'Check');

async function openPage(browser, device) {
  const context = await browser.newContext(device);
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); this.onmessage?.({ data: '\x1b[?2004h$ ' }); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(url.pathname)) return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', url.pathname)) });
    if (url.pathname === '/api/translate/config' && method === 'GET') return json({ provider: 'deepseek', providers: {}, review_before_send: reviewSwitch });
    if (url.pathname === '/api/translate' && method === 'POST') {
      const body = route.request().postDataJSON();
      requests.push(body);
      return json({ text: translation(body.text), translated: true });
    }
    if (url.pathname === '/api/learn/settings') return json({ collect: false });
    if (url.pathname === '/api/remote-servers') return json([]);
    if (url.pathname === '/api/tasks' && method === 'GET') return json(TASKS);
    if (url.pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (url.pathname === '/api/tasks/terminal-activity') return json({});
    if (url.pathname === '/api/tasks/terminal-subagents') return json({});
    const terminals = url.pathname.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (terminals && method === 'GET') return json(TERMINALS[terminals[1]] || []);
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  await page.locator('.h5-task-item', { hasText: 'Fix login' }).click();
  await page.locator('#h5-tasks .h5-terminal-list[aria-label="Fix login"] .h5-terminal-main', { hasText: 'Terminal 1' }).click();
  await page.waitForFunction(() => window.sockets.length > 0 && window.sockets.at(-1).readyState === 1 && document.querySelector('.h5-xterm:not([hidden]) .xterm-rows')?.textContent.includes('$'));
  // A shell's row starts folded on a computer: opened as the person does it, with Ctrl+;.
  if (!device.hasTouch) {
    await page.waitForFunction(() => document.getElementById('h5-bottom').getAttribute('data-block') === 'collapsed');
    await page.keyboard.press('Control+;');
    await page.waitForFunction(() => document.getElementById('h5-bottom').getAttribute('data-block') === 'open');
  }
  return { context, page, input: page.locator('#h5-translate-input') };
}

const sent = page => page.evaluate(() => window.sockets.flatMap(socket => socket.sent).filter(item => !item.startsWith('{')));
const clearSent = page => page.evaluate(() => { for (const socket of window.sockets) socket.sent = []; });
const focusBox = page => page.evaluate(() => document.getElementById('h5-translate-input').focus());
const height = input => input.evaluate(element => element.offsetHeight);
// A paste or a drop as the browser reports it; returns whether the page left it to the browser.
const give = (input, text, kind = 'paste') => input.evaluate((element, [value, type]) => {
  const data = new DataTransfer();
  data.setData('text/plain', value);
  const init = { bubbles: true, cancelable: true };
  return element.dispatchEvent(type === 'paste' ? new ClipboardEvent(type, { ...init, clipboardData: data }) : new DragEvent(type, { ...init, dataTransfer: data }));
}, [text, kind]);
const waitFor = async (check, label) => { for (let i = 0; i < 100; i += 1) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 50)); } throw new Error(`Timed out: ${label}`); };
// The plain send (as typed): the send arrow of the input row.
const sendArrow = page => page.locator('#h5-translate-send').click();
// Translate and send, the owner's decision of 2026-12-24 (the plain send is as typed): Option/Alt+Enter on a computer; on a touch screen the row's "Translate and send"
// button, which is there only for a text with Chinese, so another text is translated by the action behind it.
async function translateSend(page) {
  const own = page.locator('.h5-draft-actions #h5-translate-button'); // the classic touch draft box keeps its own Send
  if (await own.isVisible()) return own.click();
  if (await page.evaluate(() => matchMedia('(pointer: coarse)').matches)) return page.evaluate(() => { const own = document.getElementById('h5-line-translate'); if (own) own.click(); else window.H5UI.actions.translateDraft(); });
  return page.locator('#h5-translate-input').press('Alt+Enter');
}
// What reaches the terminal for one send, without the Enter that follows.
async function delivered(page, act) {
  await clearSent(page);
  await act();
  await waitFor(async () => (await sent(page)).includes('\r'), 'sent');
  const out = await sent(page);
  assert.equal(out.length, 2, 'one paste and one Enter');
  return out[0];
}
const paste = text => `\x1b[200~${text}\x1b[201~`;

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    for (const [name, device] of [['desktop', DESKTOP], ['phone', TOUCH]]) {
      reviewSwitch = false;
      translation = text => text.replace(CJK, 'Check');
      const { context, page, input } = await openPage(browser, device);
      await focusBox(page);
      const oneLine = await height(input);
      assert.equal(await give(input, 'a\nb\nc'), true, `${name}: a short paste is left to the browser`);
      assert.equal(await input.inputValue(), '');

      await page.keyboard.type('see ');
      assert.equal(await give(input, BLOCK.replace(/\n/g, '\r\n')), false);
      assert.equal(await input.inputValue(), `see ${MARKER}`, name);
      await page.keyboard.type(' now');
      assert.ok(await height(input) < oneLine * 2.5, `${name}: the box stays short`);
      if (name === 'desktop') assert.equal(await height(input), oneLine, 'one line on a computer');
      if (SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: path.join(SHOTS, `paste-fold-${name}.png`) }); }

      // Backspace after the marker and Delete before it take all of it; undo brings it and its block back.
      for (let i = 0; i < 4; i += 1) await page.keyboard.press('Backspace');
      await page.keyboard.press('Backspace');
      assert.equal(await input.inputValue(), 'see ', `${name}: Backspace`);
      await page.evaluate(() => document.execCommand('undo'));
      assert.equal(await input.inputValue(), `see ${MARKER}`, `${name}: undo`);
      await input.evaluate(element => element.setSelectionRange(4, 4));
      await page.keyboard.press('Delete');
      assert.equal(await input.inputValue(), 'see ', `${name}: Delete`);
      await page.evaluate(() => document.execCommand('undo'));
      assert.equal(await input.inputValue(), `see ${MARKER}`);

      // Another session and back: marker and block stay with their session.
      await page.evaluate(() => window.H5UI.actions.openRow('local|1', { kind: 'terminal', id: 'second' }));
      await waitFor(async () => (await input.inputValue()) === '', 'the other session has its own box');
      await page.evaluate(() => window.H5UI.actions.openRow('local|1', { kind: 'terminal', id: 'h5-default' }));
      await waitFor(async () => (await input.inputValue()) === `see ${MARKER}`, 'back');
      await focusBox(page);
      assert.equal(await delivered(page, () => sendArrow(page)), paste(`see ${sentBlock}`), `${name}: the full text, indentation kept`);
      await waitFor(async () => (await input.inputValue()) === '', 'emptied');

      // Translate: the block is not in the request and is back in what is sent.
      await focusBox(page);
      await page.keyboard.type(`${CJK} `);
      await give(input, BLOCK, 'drop');
      assert.equal(await input.inputValue(), `${CJK} ${MARKER}`, `${name}: a drop folds, and numbers start again`);
      assert.equal(await delivered(page, () => translateSend(page)), paste(`Check ${sentBlock}`));
      assert.equal(requests.at(-1).text, `${CJK} ${MARKER}`);

      // A translator that loses the marker: the block goes at the end.
      translation = () => 'Check';
      await waitFor(async () => (await input.inputValue()) === '', 'emptied');
      await focusBox(page);
      await page.keyboard.type(`${CJK} `);
      await give(input, BLOCK);
      assert.equal(await delivered(page, () => translateSend(page)), paste(`Check\r${sentBlock}`));

      // Review before sending: the English keeps the marker, the block stays attached.
      reviewSwitch = true;
      translation = text => text.replace(CJK, 'Check');
      await waitFor(async () => (await input.inputValue()) === '', 'emptied');
      await focusBox(page);
      await page.keyboard.type(`${CJK} `);
      await give(input, BLOCK);
      await clearSent(page);
      await translateSend(page);
      await waitFor(async () => (await input.inputValue()) === `Check ${MARKER}`, 'reviewed');
      assert.deepEqual(await sent(page), []);
      await focusBox(page);
      assert.equal(await delivered(page, () => translateSend(page)), paste(`Check ${sentBlock}`));
      await context.close();
    }
    assert.deepEqual(pageErrors, []);
    console.log('paste fold: passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
