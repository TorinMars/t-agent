// Where an uploaded file's link goes ("Where an uploaded file's link goes" in docs/design/page-terminal-and-bottom-bar.md) in real headless Chromium, on a
// phone (touch, 390px) and on a computer: into our input while it is the active one (the row over Claude's or a shell's prompt, or the classic draft box the
// person was last in), else into the terminal; for the picker, a paste, a drop and the Paste sheet; decided when the upload is delivered, never into another
// session's field. The kit is scripts/h5-input-row-kit.cjs; the upload service is a stand-in and the clipboard a stub in the page.
const assert = require('node:assert/strict');
const { CLEAR, pageErrors, useOrigin, openPage, focusOf, drawFooter, onPrompt, modeIs, claudeOn, launch, drawShell } = require('./h5-input-row-kit.cjs');
useOrigin('http://localhost:4621');

const PNG = [137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4];
const file = name => ({ name, mimeType: 'image/png', buffer: Buffer.from(PNG) });

// The stand-in of the upload service: each upload gets the next link; `hold()` keeps the bytes' POST open until the returned function is called.
async function uploads(context) {
  const service = { count: 0, gate: null, posts: 0 };
  service.hold = () => { let free; service.gate = new Promise(resolve => { free = resolve; }); return () => { service.gate = null; free(); }; };
  await context.route('**/api/oss/config', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ enabled: true }) }));
  await context.route('**/api/oss/upload-policy', route => {
    service.count += 1;
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ host: 'https://bucket.oss.test', fields: { key: 'k' }, url: `https://images.example/${service.count}.png`, expiresAt: '2027-01-01T00:00:00.000Z' }) });
  });
  await context.route('https://bucket.oss.test/**', async route => {
    service.posts += 1;
    await service.gate;
    return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, body: '' });
  });
  return service;
}

async function start(browser, { touch = false, terminal = 'Claude 1', classic = false } = {}) {
  const server = { translations: [], question: null };
  const { context, page } = await openPage(browser, server, { viewport: touch ? { width: 390, height: 760 } : { width: 1280, height: 720 }, touch, terminal, storage: { ...CLEAR, ...(classic ? { 'h5-input-block': 'off' } : {}) } });
  const service = await uploads(context);
  if (!classic) await claudeOn(page);
  if (!classic && terminal === 'Claude 1') {
    const under = await drawFooter(page, 0);
    await modeIs(page, 'open');
    await onPrompt(page, under);
  }
  if (!classic && terminal === 'Shell 1') {
    const under = await drawShell(page);
    // A shell's row starts folded on a computer.
    await modeIs(page, touch ? 'open' : 'collapsed');
    if (touch) await onPrompt(page, under);
  }
  return { context, page, service };
}

const box = page => page.evaluate(() => document.getElementById('h5-translate-input').value);
const setBox = (page, text, caret = text.length) => page.evaluate(([value, at]) => {
  const input = document.getElementById('h5-translate-input');
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.setSelectionRange(at, at);
}, [text, caret]);
// What every terminal socket of the page was sent that holds a link.
const linked = page => page.evaluate(() => window.sockets.flatMap(socket => socket.sent).filter(item => item.includes('images.example')));
const link = n => `https://images.example/${n}.png`;
const focusTerminal = page => page.evaluate(() => document.querySelector('.h5-xterm:not([hidden]) textarea').focus());
const focusBox = page => page.evaluate(() => document.getElementById('h5-translate-input').focus());
const blur = page => page.evaluate(() => document.activeElement.blur());

// The ways an upload starts.
async function pick(page, name = 'pick.png') {
  const chooser = page.waitForEvent('filechooser');
  await page.evaluate(() => window.H5UI.actions.key({ action: 'image' })); // the tools row, the plus menu and the fan all click this one input
  await (await chooser).setFiles(file(name));
}
const gesture = (page, type, selector) => page.evaluate(([kind, sel, bytes]) => {
  const data = new DataTransfer();
  data.items.add(new File([new Uint8Array(bytes)], 'gesture.png', { type: 'image/png' }));
  const node = document.querySelector(sel);
  const event = kind === 'paste' ? new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }) : new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true });
  node.dispatchEvent(event);
  return event.defaultPrevented;
}, [type, selector, PNG]);
const TERMINAL_AREA = '.h5-xterm:not([hidden]) .xterm-screen';
const TERMINAL_INPUT = '.h5-xterm:not([hidden]) textarea';
// The clipboard of the Paste action, a stub in the page: `read` answers with a picture, or refuses so the Paste sheet opens.
async function clipboardPaste(page, mode) {
  await page.evaluate(([how, bytes]) => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      read: () => (how === 'deny' ? Promise.reject(new DOMException('denied', 'NotAllowedError')) : Promise.resolve([{ types: ['image/png'], getType: async () => new Blob([new Uint8Array(bytes)], { type: 'image/png' }) }])),
      writeText: async () => {},
    } });
  }, [mode, PNG]);
  await page.evaluate(() => window.H5UI.actions.key({ action: 'paste' }));
  if (mode !== 'deny') return;
  await page.locator('#h5-paste-text').waitFor();
  await gesture(page, 'paste', '#h5-paste-text');
  await page.locator('#h5-paste').waitFor({ state: 'detached' });
}

// Runs one upload and says where the link went: the box's new value and what the terminals were sent.
async function delivered(page, service, run) {
  const before = { box: await box(page), sent: (await linked(page)).length };
  const count = service.count + 1;
  await run();
  await page.waitForFunction(([url, was]) => document.getElementById('h5-translate-input').value.includes(url)
    || window.sockets.flatMap(socket => socket.sent).filter(item => item.includes('images.example')).length > was, [link(count), before.sent]);
  await page.waitForTimeout(150);
  return { url: link(count), box: await box(page), sent: (await linked(page)).slice(before.sent), before: before.box };
}
const intoField = (result, expected, label) => {
  assert.equal(result.box, expected, `${label}: the link is in our field`);
  assert.deepEqual(result.sent, [], `${label}: the terminal received nothing`);
};
const intoTerminal = (result, label) => {
  assert.equal(result.box, result.before, `${label}: our field is unchanged`);
  assert.equal(result.sent.length, 1, `${label}: one paste to the terminal`);
  assert.ok(result.sent[0].includes(`${result.url} `), `${label}: with the link and a space`);
};

// The row over the prompt (Claude's, a shell's): ours, then handed to the terminal.
async function overPrompt(browser, touch, terminal) {
  const label = `${touch ? 'phone' : 'computer'}, ${terminal}`;
  const { context, page, service } = await start(browser, { touch, terminal });
  const ways = {
    picker: () => pick(page),
    'paste into the terminal': () => gesture(page, 'paste', TERMINAL_INPUT),
    'drop on the terminal': () => gesture(page, 'drop', TERMINAL_AREA),
    'Paste with a picture': () => clipboardPaste(page, 'image'),
    'Paste sheet': () => clipboardPaste(page, 'deny'),
  };
  // A shell on a computer starts folded: the link goes into the terminal until the row is opened.
  if (!touch && terminal === 'Shell 1') {
    await modeIs(page, 'collapsed');
    intoTerminal(await delivered(page, service, ways.picker), `${label}, row folded on a new page`);
    await page.keyboard.press('Control+;');
    await modeIs(page, 'open');
  }
  for (const [name, run] of Object.entries(ways)) {
    await setBox(page, 'look  now', 5);
    const result = await delivered(page, service, run);
    intoField(result, `look ${result.url} now`, `${label}, row open, ${name}`);
    if (touch) assert.notEqual(await focusOf(page), 'field', `${label}, ${name}: the phone's keyboard is not opened`);
  }
  await setBox(page, 'keep this');
  await page.locator('#h5-row-prompt')[touch ? 'tap' : 'click']();
  await modeIs(page, 'collapsed');
  for (const [name, run] of Object.entries(ways)) intoTerminal(await delivered(page, service, run), `${label}, row folded, ${name}`);
  await context.close();
}

// The classic bar (the switch off), both inputs on the screen: the one the person was last in.
async function lastOfTwo(browser, touch) {
  const label = `${touch ? 'phone' : 'computer'}, classic bar`;
  const { context, page, service } = await start(browser, { touch, classic: true });
  await focusBox(page);
  await setBox(page, 'see');
  await blur(page);
  let result = await delivered(page, service, () => pick(page));
  intoField(result, `see ${result.url}`, `${label}, last in the box, picker`);
  await focusBox(page);
  result = await delivered(page, service, () => clipboardPaste(page, 'deny'));
  intoField(result, `see ${link(service.count - 1)} ${result.url}`, `${label}, box, Paste sheet`);
  await focusTerminal(page);
  for (const [name, run] of Object.entries({ picker: () => pick(page), 'Paste sheet': () => clipboardPaste(page, 'deny'), 'keyboard paste': () => gesture(page, 'paste', TERMINAL_INPUT) })) {
    intoTerminal(await delivered(page, service, run), `${label}, last in the terminal, ${name}`);
  }
  // A picture pasted onto the box stays the box's.
  await setBox(page, '');
  result = await delivered(page, service, () => gesture(page, 'paste', '#h5-translate-input'));
  intoField(result, result.url, `${label}, pasted onto the box`);
  await context.close();
}

// Decided at delivery: the row folded while the bytes go up, and another session shown.
async function atDelivery(browser) {
  const { context, page, service } = await start(browser);
  await setBox(page, 'mine');
  let free = service.hold();
  let result = await delivered(page, service, async () => {
    await pick(page);
    await page.locator('#h5-row-prompt').click();
    await modeIs(page, 'collapsed');
    free();
  });
  intoTerminal(result, 'folded during the upload');
  await page.locator('#h5-row-prompt').click();
  await modeIs(page, 'open');

  free = service.hold();
  const sent = (await linked(page)).length;
  await pick(page);
  await page.locator('#h5-tasks .h5-terminal-main', { hasText: 'Shell 1' }).click();
  await page.waitForFunction(() => document.getElementById('h5-session-name').textContent === 'Shell 1');
  await focusBox(page);
  await setBox(page, 'the shell');
  free();
  await page.locator('#h5-retain-text').waitFor();
  await page.waitForTimeout(150);
  assert.equal(await box(page), 'the shell', 'session changed: never into the other session\'s field');
  assert.equal((await linked(page)).length, sent, 'and into no terminal: the link is kept on screen');
  await context.close();
}

(async () => {
  const browser = await launch();
  try {
    for (const touch of [true, false]) {
      await overPrompt(browser, touch, 'Claude 1');
      await overPrompt(browser, touch, 'Shell 1');
      await lastOfTwo(browser, touch);
    }
    await atDelivery(browser);
  } finally {
    await browser.close();
  }
  assert.deepEqual(pageErrors, [], 'no page errors');
  console.log('h5 upload target: ok (the active input, phone and computer)');
})().catch(error => { console.error(error); process.exit(1); });
