// Translate-and-send with the session context and "Review before sending", in real Chromium with the real xterm. The terminal screen is written into xterm
// through a mocked socket; the server is mocked (no data folder is used). Checks: the request carries { title, recent } (the end of the screen, secret-looking
// lines left out); with the switch off the translation is sent as before; with it on the Translate button puts the English in the box and sends nothing,
// Enter or the Translate button on the reviewed English (unchanged or edited) sends the box without a request and hands the pair to the Learn collection,
// Escape on the unchanged English puts the Chinese back, Chinese typed into the reviewed box is translated again, the plain send sends the box as typed
// and collects only when the box still came from the translation; English-only text is sent as before; the capsule names the keys on a keyboard and the
// Translate button on a touch screen.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
// The mock translates these texts (the page does not look for Chinese itself, the server does); any other text comes back as it is, `translated: false`.
// CJK_WORD is Chinese written with escapes (this file may not hold Chinese characters): the reviewed box that gets Chinese again is translated again.
const CJK_WORD = '\u73b0\u5728';
const TRANSLATIONS = { one: 'Fix this window', two: 'Line one\nLine two', three: 'Restart the dev server', [`Fix this window${CJK_WORD}`]: 'Fix this window now' };
const pageErrors = [];
const requests = []; // the bodies of POST /api/translate
const cards = []; // the bodies of POST /api/learn/cards
let reviewSwitch = false;
let configFails = false;
let typedSend = 'typed'; // "When you press Send"

const TASKS = [{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }];
const TERMINALS = { 1: [{ terminal_id: 'h5-default', title: 'Terminal 1' }] };
const DESKTOP = { viewport: { width: 1280, height: 800 } };
const TOUCH = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148' };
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
    if (url.pathname === '/api/translate/config' && method === 'GET') return configFails ? json({ error: 'down' }, 500) : json({ provider: 'deepseek', providers: {}, enabled: true, hasApiKey: true, typed_send: typedSend, review_before_send: reviewSwitch });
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
  // A shell's row starts folded on a computer: open it, as the person does with Ctrl+;.
  await page.evaluate(() => window.H5UI.actions.openInputRow?.());
}
// Escape in the box folds the input row away, so it is opened again first.
const fill = async (input, text) => { await input.page().evaluate(() => window.H5UI.actions.openInputRow?.()); await input.click(); await input.fill(text); };
const pressTranslate = page => page.locator('#h5-translate-input').press('Alt+Enter');
const pressSendArrow = page => page.locator('#h5-translate-send').click(); // the plain send, as typed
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
    await page.locator('.h5-notice-capsule .h5-notice-message', { hasText: 'Translated: check it, then press Enter to send. Esc puts your text back.' }).waitFor({ timeout: 5000 }); // feedback: a capsule, with the keys of a keyboard
    assert.equal(await activeId(page), 'h5-translate-input', 'the focus stays in the box');
    assert.equal(requests.length, 2);
    assert.equal((await typedToTerminal(page)).length, before, 'nothing was sent');

    // Escape on the unchanged English: the Chinese is back, no second request, the focus stays in the box.
    await input.press('Escape');
    await waitFor(async () => (await input.inputValue()) === 'one', 'the original is back');
    assert.equal(requests.length, 2, 'no request for the way back');
    assert.equal((await typedToTerminal(page)).length, before);
    assert.equal(await activeId(page), 'h5-translate-input', 'Escape here does not leave the box');
    // Escape on a box that holds anything else keeps its old job: the focus goes to the terminal.
    await input.press('Escape');
    await waitFor(async () => (await activeId(page)) !== 'h5-translate-input', 'Escape leaves the box');
    assert.equal(await input.inputValue(), 'one');

    // Translate again, Enter on the unchanged English: the box is sent as it is, no request, the pair goes to the Learn collection.
    await fill(input, 'three');
    await pressTranslate(page);
    await waitFor(async () => (await input.inputValue()) === 'Restart the dev server', 'translated again');
    assert.equal(requests.length, 3);
    await input.press('Enter');
    await waitFor(async () => (await typedToTerminal(page)).length >= before + 2, 'Enter sends the reviewed English');
    assert.deepEqual((await typedToTerminal(page)).slice(before), ['Restart the dev server', '\r'], 'the unchanged English was sent');
    assert.equal(requests.length, 3, 'Enter on a reviewed translation asks for no translation');
    assert.equal(await input.inputValue(), '');
    await waitFor(async () => cards.length === 2, 'a card is collected');
    assert.deepEqual([cards[1].en, cards[1].zh, cards[1].context], ['Restart the dev server', 'three', 'Fix login'], 'the Chinese it came from');

    // Edited English: Enter sends the edited text; the Translate button does the same.
    for (const [key, suffix] of [['Enter', ' please'], ['button', ' today']]) {
      const mark = (await typedToTerminal(page)).length;
      const known = cards.length;
      const asked = requests.length;
      await fill(input, 'one');
      await pressTranslate(page);
      await waitFor(async () => (await input.inputValue()) === 'Fix this window', 'translated for an edit');
      await input.press('End');
      await page.keyboard.type(suffix);
      if (key === 'Enter') await input.press('Enter'); else await pressTranslate(page);
      await waitFor(async () => (await typedToTerminal(page)).length >= mark + 2, `the edited text is sent (${key})`);
      assert.deepEqual((await typedToTerminal(page)).slice(mark), [`Fix this window${suffix}`, '\r'], `the edited English was sent (${key})`);
      assert.equal(requests.length, asked + 1, `only the first press translated (${key})`);
      await waitFor(async () => cards.length === known + 1, `a card is collected (${key})`);
      assert.deepEqual([cards.at(-1).en, cards.at(-1).zh], [`Fix this window${suffix}`, 'one']);
    }

    // Chinese typed into the reviewed box: Translate translates again (a new review step), nothing is sent.
    {
      const mark = (await typedToTerminal(page)).length;
      const asked = requests.length;
      await fill(input, 'one');
      await pressTranslate(page);
      await waitFor(async () => (await input.inputValue()) === 'Fix this window', 'translated before the Chinese');
      await input.press('End');
      await page.keyboard.insertText(CJK_WORD);
      await input.press('Alt+Enter');
      await waitFor(async () => (await input.inputValue()) === 'Fix this window now', 'translated again');
      assert.equal(requests.length, asked + 2, 'a second request for the box with Chinese');
      assert.equal(requests.at(-1).text, `Fix this window${CJK_WORD}`);
      assert.equal((await typedToTerminal(page)).length, mark, 'nothing was sent');
      await input.press('Escape'); // the new review step: the text with Chinese is back
      await waitFor(async () => (await input.inputValue()) === `Fix this window${CJK_WORD}`, 'back to what was translated');
    }

    // The send arrow still sends the box as typed, no request, the pair goes to the Learn collection.
    await input.fill('');
    await fill(input, 'one');
    await pressTranslate(page);
    await waitFor(async () => (await input.inputValue()) === 'Fix this window', 'translated for the arrow');
    const arrow = (await typedToTerminal(page)).length;
    const asked = requests.length;
    const known = cards.length;
    await input.press('End');
    await page.keyboard.type(' soon');
    await pressSendArrow(page);
    await waitFor(async () => (await typedToTerminal(page)).length >= arrow + 2, 'the arrow sends the reviewed text');
    assert.deepEqual((await typedToTerminal(page)).slice(arrow), ['Fix this window soon', '\r'], 'the box was sent as typed');
    assert.equal(requests.length, asked, 'the send arrow asks for no translation');
    await waitFor(async () => cards.length === known + 1, 'a card is collected');
    assert.deepEqual([cards.at(-1).en, cards.at(-1).zh, cards.at(-1).context], ['Fix this window soon', 'one', 'Fix login']);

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
    assert.equal(cards.length, known + 1, 'no card for text typed from scratch');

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

    // "Send translated": Enter and the arrow translate Chinese, Option/Alt+Enter sends as typed; commands and text without Chinese go unchanged.
    {
      configFails = false;
      reviewSwitch = false;
      typedSend = 'translated';
      const swapped = await openPage(browser);
      await draw(swapped.page, SCREEN);
      await swapped.page.waitForFunction(() => window.H5UI.get().typedSend === 'translated');
      TRANSLATIONS[CJK_WORD] = 'Now';
      const asked = requests.length;
      for (const [send, text, expected, translates] of [
        [() => swapped.input.press('Enter'), CJK_WORD, 'Now', 1],
        [() => pressSendArrow(swapped.page), CJK_WORD, 'Now', 1],
        [() => pressTranslate(swapped.page), CJK_WORD, CJK_WORD, 0],
        [() => swapped.input.press('Enter'), 'git status', 'git status', 0],
        [() => swapped.input.press('Enter'), `/compact ${CJK_WORD}`, `/compact ${CJK_WORD}`, 0],
      ]) {
        const mark = (await typedToTerminal(swapped.page)).length;
        const before = requests.length;
        await fill(swapped.input, text);
        await send();
        await waitFor(async () => (await typedToTerminal(swapped.page)).length >= mark + 2, `sent: ${expected}`);
        assert.deepEqual((await typedToTerminal(swapped.page)).slice(mark), [expected, '\r']);
        assert.equal(requests.length, before + translates, `requests for ${expected}`);
      }
      assert.equal(requests.length, asked + 2);
      assert.equal(await swapped.page.locator('#h5-translate-send').first().getAttribute('aria-label'), 'Translate and send');
      await swapped.context.close();
      typedSend = 'typed';
    }

    // "Translate into the box, not sent": the first press translates, the second sends the box, never translating again; Undo and Escape bring the text back.
    {
      typedSend = 'box';
      reviewSwitch = false;
      const boxed = await openPage(browser);
      await draw(boxed.page, SCREEN);
      await boxed.page.waitForFunction(() => window.H5UI.get().typedSend === 'box');
      const mark = () => typedToTerminal(boxed.page).then(list => list.length);
      const start = await mark();
      const asked = requests.length;
      await fill(boxed.input, CJK_WORD);
      await boxed.input.press('Enter');
      await waitFor(async () => (await boxed.input.inputValue()) === 'Now', 'the English is in the box');
      assert.equal(await mark(), start, 'nothing was sent');
      await boxed.page.locator('.h5-notice-capsule button', { hasText: 'Undo' }).click();
      await waitFor(async () => (await boxed.input.inputValue()) === CJK_WORD, 'Undo brings the text back');
      await boxed.input.press('Enter');
      await waitFor(async () => (await boxed.input.inputValue()) === 'Now', 'translated again');
      await boxed.input.press('Escape');
      await waitFor(async () => (await boxed.input.inputValue()) === CJK_WORD, 'Escape brings the text back');
      await fill(boxed.input, CJK_WORD);
      await pressSendArrow(boxed.page);
      await waitFor(async () => (await boxed.input.inputValue()) === 'Now', 'the arrow translates into the box');
      await boxed.input.press('Enter');
      await waitFor(async () => (await mark()) >= start + 2, 'the second press sends');
      assert.deepEqual((await typedToTerminal(boxed.page)).slice(start), ['Now', '\r']);
      assert.equal(requests.length, asked + 3, 'one request a translation, none for the send');
      // The other send goes as typed; a command and text without Chinese are sent at once.
      for (const [key, text] of [['Alt+Enter', CJK_WORD], ['Enter', `/compact ${CJK_WORD}`], ['Enter', 'git status']]) {
        const from = await mark();
        await fill(boxed.input, text);
        await boxed.input.press(key);
        await waitFor(async () => (await mark()) >= from + 2, `sent: ${text}`);
        assert.deepEqual((await typedToTerminal(boxed.page)).slice(from), [text, '\r']);
      }
      assert.equal(requests.length, asked + 3);
      await boxed.context.close();
      typedSend = 'typed';
      reviewSwitch = true;
    }

    // A touch screen has no Escape key: the capsule names Send, and tapping it sends the reviewed English without a new request.
    {
      configFails = false;
      const touch = await openPage(browser, TOUCH);
      await draw(touch.page, SCREEN);
      const asked = requests.length;
      await touch.input.focus(); // on a touch screen the box is hidden until it has the focus
      await touch.input.fill('one');
      await touch.page.evaluate(() => window.H5UI.actions.translateDraft()); // translate: the English text has no button of its own
      await waitFor(async () => (await touch.input.inputValue()) === 'Fix this window', 'touch: the English is in the box');
      await touch.page.locator('.h5-notice-capsule .h5-notice-message', { hasText: 'Translated: check it, then tap Send' }).waitFor({ timeout: 5000 });
      assert.equal(requests.length, asked + 1);
      await touch.page.locator('#h5-translate-send').tap();
      await waitFor(async () => (await typedToTerminal(touch.page)).includes('\r'), 'touch: the reviewed English is sent');
      assert.deepEqual(await typedToTerminal(touch.page), ['Fix this window', '\r']);
      assert.equal(requests.length, asked + 1, 'touch: no second request');
      await touch.context.close();
    }
    assert.deepEqual(pageErrors, [], 'no page errors');
    console.log('h5 translate context and review before sending: all checks passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
