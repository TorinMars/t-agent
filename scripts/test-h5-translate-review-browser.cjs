// Translate-and-send with the session context and "Review before sending", in real Chromium with the real xterm. The terminal screen is written into xterm
// through a mocked socket; the server is mocked (no data folder is used). Checks: the request carries { title, recent } (the end of the screen, secret-looking
// lines left out); with the switch off the translation is sent as before; with it on the Translate button puts the English in the box and sends nothing,
// a second press on the unchanged English puts the Chinese back without a request, the send arrow sends the box as typed and hands the pair to the Learn
// collection only when the box still came from the translation; English-only text is sent as before.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
// The mock translates these texts (the page does not look for Chinese itself, the server does); any other text comes back as it is, `translated: false`.
const TRANSLATIONS = { one: 'Fix this window', two: 'Line one\nLine two' };
const pageErrors = [];
const requests = []; // the bodies of POST /api/translate
const cards = []; // the bodies of POST /api/learn/cards
let reviewSwitch = false;
let configFails = false;

const TASKS = [{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }];
const TERMINALS = { 1: [{ terminal_id: 'h5-default', title: 'Terminal 1' }] };
const DESKTOP = { viewport: { width: 1280, height: 800 } };
const SCREEN = ['$ npm test', 'Error: window is not defined', 'export ANTHROPIC_API_KEY=abcd1234efgh5678', '  at login.js:12', 'me % '];

async function openPage(browser, device = DESKTOP) {
  const context = await browser.newContext(device);
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
      emit(data) { this.onmessage?.({ data }); }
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
    if (url.pathname === '/api/translate/config' && method === 'GET') return configFails ? json({ error: 'down' }, 500) : json({ provider: 'deepseek', providers: {}, review_before_send: reviewSwitch });
    if (url.pathname === '/api/translate' && method === 'POST') {
      const body = route.request().postDataJSON();
      requests.push(body);
      return TRANSLATIONS[body.text] ? json({ text: TRANSLATIONS[body.text], translated: true }) : json({ text: body.text, translated: false });
    }
    if (url.pathname === '/api/learn/cards' && method === 'POST') { cards.push(route.request().postDataJSON()); return json({ ok: true }); }
    if (url.pathname === '/api/learn/settings') return json({ collect: true });
    if (url.pathname === '/api/remote-servers') return json([]);
    if (url.pathname === '/api/tasks' && method === 'GET') return json(TASKS);
    if (url.pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (url.pathname === '/api/tasks/terminal-activity') return json({});
    if (url.pathname === '/api/tasks/terminal-subagents') return json({});
    const terminals = url.pathname.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (terminals && method === 'GET') return json(TERMINALS[terminals[1]] || []);
    if (url.pathname === '/api/system/check-update' || url.pathname === '/api/system/update-status') return json({ status: 'up_to_date', local_version: '1.0.0' });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  await page.locator('.h5-task-item', { hasText: 'Fix login' }).click();
  await page.locator('#h5-tasks .h5-terminal-list[aria-label="Fix login"] .h5-terminal-main', { hasText: 'Terminal 1' }).click();
  await page.waitForFunction(() => window.sockets.length > 0 && window.sockets.at(-1).readyState === 1 && document.querySelector('.h5-xterm:not([hidden]) .xterm-rows'));
  return { context, page, input: page.locator('#h5-translate-input') };
}

const typedToTerminal = page => page.evaluate(() => window.sockets.at(-1).sent.filter(item => !item.startsWith('{')));
let screens = 0;
async function draw(page, rows) {
  const sentinel = `SCREEN${++screens}`;
  const body = rows.map(text => `${text}\x1b[K`).join('\r\n');
  await page.evaluate(text => window.sockets.at(-1).emit(text), `\x1b[?2004h\x1b[H\x1b[2J${body}\r\n${sentinel}`);
  await page.waitForFunction(text => document.querySelector('.h5-xterm:not([hidden]) .xterm-rows').textContent.includes(text), sentinel);
  await page.evaluate(([x, y]) => window.sockets.at(-1).emit(`\r\x1b[2K\x1b[${y + 1};${x + 1}H`), [5, rows.length - 1]);
  await page.waitForFunction(text => !document.querySelector('.h5-xterm:not([hidden]) .xterm-rows').textContent.includes(text), sentinel);
}
const fill = async (input, text) => { await input.click(); await input.fill(text); };
const pressTranslate = page => page.locator('#h5-translate-button').click();
async function pressSendArrow(page) {
  if (await page.locator('#h5-more').isVisible()) await page.locator('#h5-more').click(); // on a computer "Send as typed" is an item of More tools
  await page.locator('#h5-translate-send').click();
}
const waitFor = async (check, label) => { for (let i = 0; i < 100; i += 1) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 50)); } throw new Error(`Timed out: ${label}`); };
const activeId = page => page.evaluate(() => document.activeElement && document.activeElement.id);

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const { context, page, input } = await openPage(browser);
    await draw(page, SCREEN);

    // Switch off: translated and sent as before, with the context along.
    await fill(input, 'one');
    await pressTranslate(page);
    await waitFor(async () => (await typedToTerminal(page)).includes('\r'), 'the translation is sent');
    assert.deepEqual(await typedToTerminal(page), ['Fix this window', '\r'], 'switch off: translated and sent');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].text, 'one');
    assert.equal(requests[0].context.title, 'Fix login', 'the task title is the context title');
    assert.ok(requests[0].context.recent.includes('$ npm test') && requests[0].context.recent.includes('Error: window is not defined') && requests[0].context.recent.includes('at login.js:12'), 'the end of the terminal is sent');
    assert.equal(/ANTHROPIC_API_KEY|abcd1234/.test(requests[0].context.recent), false, 'a line that looks like a secret is left out');
    assert.ok(requests[0].context.recent.length <= 2000);
    assert.equal(await input.inputValue(), '');
    await waitFor(async () => cards.length === 1, 'the sent translation is collected (as before)');
    assert.deepEqual([cards[0].en, cards[0].zh], ['Fix this window', 'one']);

    // Switch on: the English goes into the box, nothing is sent.
    reviewSwitch = true;
    const before = (await typedToTerminal(page)).length;
    await fill(input, 'one');
    await pressTranslate(page);
    await waitFor(async () => (await input.inputValue()) === 'Fix this window', 'the English is in the box');
    await page.locator('.h5-notice-capsule .h5-notice-message', { hasText: 'Translated: check it and send' }).waitFor({ timeout: 5000 }); // feedback: a capsule
    assert.equal(await activeId(page), 'h5-translate-input', 'the focus stays in the box');
    assert.equal(requests.length, 2);
    assert.equal((await typedToTerminal(page)).length, before, 'nothing was sent');

    // Pressed again on the unchanged English: the Chinese is back, no second request.
    await pressTranslate(page);
    await waitFor(async () => (await input.inputValue()) === 'one', 'the original is back');
    assert.equal(requests.length, 2, 'no request for the way back');
    assert.equal((await typedToTerminal(page)).length, before);
    assert.equal(await activeId(page), 'h5-translate-input');

    // Translate again, edit, send with the arrow: the box as typed, no request, the pair goes to the Learn collection.
    await pressTranslate(page);
    await waitFor(async () => (await input.inputValue()) === 'Fix this window', 'translated again');
    assert.equal(requests.length, 3);
    await input.press('End');
    await page.keyboard.type(' please');
    await pressSendArrow(page);
    await waitFor(async () => (await typedToTerminal(page)).length >= before + 2, 'the reviewed text is sent');
    assert.deepEqual((await typedToTerminal(page)).slice(before), ['Fix this window please', '\r'], 'the box was sent as typed');
    assert.equal(requests.length, 3, 'the send arrow asks for no translation');
    assert.equal(await input.inputValue(), '');
    await waitFor(async () => cards.length === 2, 'a card is collected');
    assert.deepEqual([cards[1].en, cards[1].zh, cards[1].context], ['Fix this window please', 'one', 'Fix login'], 'the text that was sent and the Chinese it came from');

    // A box that no longer came from the translation (cleared, new typing) collects nothing.
    const sentBefore = (await typedToTerminal(page)).length;
    await fill(input, 'one');
    await pressTranslate(page);
    await waitFor(async () => (await input.inputValue()) === 'Fix this window', 'translated for the third time');
    await input.fill('');
    await input.fill('something else I typed from nothing at all');
    await pressSendArrow(page);
    await waitFor(async () => (await typedToTerminal(page)).length >= sentBefore + 2, 'the typed text is sent');
    await page.waitForTimeout(300);
    assert.equal(cards.length, 2, 'no card for text typed from scratch');

    // English-only text (the server says `translated: false`) is sent as before, also with the switch on.
    const sent = (await typedToTerminal(page)).length;
    await fill(input, 'git status');
    await pressTranslate(page);
    await waitFor(async () => (await typedToTerminal(page)).length >= sent + 2, 'English is sent');
    assert.deepEqual((await typedToTerminal(page)).slice(sent), ['git status', '\r']);

    // A switch that cannot be read counts as off.
    configFails = true;
    const afterFail = (await typedToTerminal(page)).length;
    await fill(input, 'one');
    await pressTranslate(page);
    await waitFor(async () => (await typedToTerminal(page)).length >= afterFail + 2, 'sent when the switch is unknown');
    assert.deepEqual((await typedToTerminal(page)).slice(afterFail), ['Fix this window', '\r']);

    await context.close();
    assert.deepEqual(pageErrors, [], 'no page errors');
    console.log('h5 translate context and review before sending: all checks passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
